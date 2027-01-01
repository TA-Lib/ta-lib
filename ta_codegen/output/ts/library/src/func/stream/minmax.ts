// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, minmaxLookbackPositional, minmaxOptionsOf } from '../shared/minmax.ts';
import type { MinmaxOptions, MinmaxResult } from '../shared/minmax.ts';
import type { minmax } from '../batch/minmax.ts';

/**** Streaming API *****/

/* Using minmax_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live MINMAX stream: one value per closed bar, bit-identical to {@link minmax}
 * over the same series. Open it with {@link minmaxOpen} or
 * {@link minmaxOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minmax](https://ta-lib.org/functions/minmax).
 */
export class MinmaxStream {
  /** @internal */
  highest: number = 0;
  /** @internal */
  lowest: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  highestIdx: number = 0;
  /** @internal */
  lowestIdx: number = 0;
  /** @internal */
  today: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outMin: number = 0;
  /** @internal */
  cur_outMax: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MinmaxStream {
    return new MinmaxStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link minmax} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MINMAX advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Values scanned for the window min and max.
   * @param out - Receives the outputs and is returned; a new {@link MinmaxOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: MinmaxOut): MinmaxOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(real)) {
      return minmaxUpdateEvent(this, real, out);
    }
    this.left = left - 1;
    if (out === undefined) {
      out = new MinmaxOut();
    }
    minmaxStepImpl(this, real, out);
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Values scanned for the window min and max.
   * @param out - Receives the outputs and is returned; a new {@link MinmaxOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: MinmaxOut): MinmaxOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MINMAX peek', 'MinmaxOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MINMAX peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tmpHigh = 0;
    let tmpLow = 0;
    let cur_outMax = 0;
    let cur_outMin = 0;
    let highest = sp.highest;
    let highestIdx = sp.highestIdx;
    let i = 0;
    let lowest = sp.lowest;
    let lowestIdx = sp.lowestIdx;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.today & sp.xMask;
    pkVal0 = inReal;
    tmpHigh = inReal;
    tmpLow = tmpHigh;
    if (highestIdx < sp.trailingIdx) {
      highestIdx = sp.trailingIdx;
      highest = ((highestIdx & sp.xMask) !== pkSlot0) ? sp.x_inReal[highestIdx & sp.xMask] : pkVal0;
      i = highestIdx;
      while (++i < sp.today) {
        tmpHigh = sp.x_inReal[i & sp.xMask];
        if (tmpHigh > highest) {
          highestIdx = i;
          highest = tmpHigh;
        }
      }
      if (i <= sp.today) {
        tmpHigh = pkVal0;
        if (tmpHigh > highest) {
          highest = tmpHigh;
        }
      }
    } else if (tmpHigh >= highest) {
      highest = tmpHigh;
    }
    if (lowestIdx < sp.trailingIdx) {
      lowestIdx = sp.trailingIdx;
      lowest = ((lowestIdx & sp.xMask) !== pkSlot0) ? sp.x_inReal[lowestIdx & sp.xMask] : pkVal0;
      i = lowestIdx;
      while (++i < sp.today) {
        tmpLow = sp.x_inReal[i & sp.xMask];
        if (tmpLow < lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
      if (i <= sp.today) {
        tmpLow = pkVal0;
        if (tmpLow < lowest) {
          lowest = tmpLow;
        }
      }
    } else if (tmpLow <= lowest) {
      lowest = tmpLow;
    }
    cur_outMax = highest;
    cur_outMin = lowest;
    if (out === undefined) {
      out = new MinmaxOut();
    }
    out.outMin = cur_outMin;
    out.outMax = cur_outMax;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link MinmaxOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: MinmaxOut): MinmaxOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MINMAX value', 'MinmaxOut');
    }
    if (out === undefined) {
      out = new MinmaxOut();
    }
    out.outMin = this.cur_outMin;
    out.outMax = this.cur_outMax;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MinmaxStream {
    const c = new MinmaxStream();
    c.highest = this.highest;
    c.lowest = this.lowest;
    c.trailingIdx = this.trailingIdx;
    c.highestIdx = this.highestIdx;
    c.lowestIdx = this.lowestIdx;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inReal = this.x_inReal.slice();
    c.cur_outMin = this.cur_outMin;
    c.cur_outMax = this.cur_outMax;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one MINMAX bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class MinmaxOut {
  /** Lowest value in each rolling window. */
  outMin: number = NaN;
  /** Highest value in each rolling window. */
  outMax: number = NaN;
}

function minmaxUpdateEvent(sp: MinmaxStream, real: number, out?: MinmaxOut): MinmaxOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MINMAX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('MINMAX update', 'MinmaxOut');
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MINMAX update', 'real');
  }
  if (out === undefined) {
    out = new MinmaxOut();
  }
  minmaxStepImpl(sp, real, out);
  sp.left--;
  return out;
}

function minmaxStepImpl(sp: MinmaxStream, inReal: number, out: MinmaxOut): void {
  const x_inReal = sp.x_inReal;
  const today = sp.today;
  const xMask = sp.xMask;
  x_inReal[today & xMask] = inReal;
  const trailingIdx = sp.trailingIdx;
  if (sp.highestIdx < trailingIdx) {
    const highest_ = x_inReal[trailingIdx & xMask];
    let highest = highest_;
    let highestIdx = trailingIdx;
    let i = trailingIdx;
    while (++i <= today) {
      const tmpHigh = x_inReal[i & xMask];
      if (tmpHigh > highest) {
        highestIdx = i;
        highest = tmpHigh;
      }
    }
    sp.highest = highest;
    sp.highestIdx = highestIdx;
  } else if (inReal >= sp.highest) {
    sp.highestIdx = today;
    sp.highest = inReal;
  }
  if (sp.lowestIdx < trailingIdx) {
    const lowest_ = x_inReal[trailingIdx & xMask];
    let i_ = trailingIdx;
    let lowest = lowest_;
    let lowestIdx = trailingIdx;
    while (++i_ <= today) {
      const tmpLow = x_inReal[i_ & xMask];
      if (tmpLow < lowest) {
        lowestIdx = i_;
        lowest = tmpLow;
      }
    }
    sp.lowest = lowest;
    sp.lowestIdx = lowestIdx;
  } else if (inReal <= sp.lowest) {
    sp.lowestIdx = today;
    sp.lowest = inReal;
  }
  const cur_outMax = sp.highest;
  sp.cur_outMax = cur_outMax;
  const cur_outMin = sp.lowest;
  sp.cur_outMin = cur_outMin;
  sp.trailingIdx = trailingIdx + 1;
  sp.today = today + 1;
  out.outMin = cur_outMin;
  out.outMax = cur_outMax;
}

function minmaxOpenImpl(
  sp: MinmaxStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMin: Float64Array,
  outMax: Float64Array,
  outStride: number,
): RetCode {
  let highest = 0;
  let lowest = 0;
  let tmpHigh = 0;
  let tmpLow = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let trailingIdx = 0;
  let today = 0;
  let i = 0;
  let highestIdx = 0;
  let lowestIdx = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Identify the minimum number of price bar needed
   * to identify at least one output over the specified
   * period.
   */
  nbInitialElementNeeded = optInTimePeriod - 1;
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the input and
   * output to be the same buffer.
   *
   * The highest and lowest values of the window are cached with their
   * indices; the window is rescanned only when a cached extremum drops out
   * of it. That is O(1)
   * per bar while the extremum sits away from the trailing edge, but it is
   * not amortized O(1): an extremum on the oldest in-window bar drops out
   * on the very next bar, so the rescan repeats and the cost stays
   * O(period) per bar for as long as that persists.
   *
   * Tracking both extrema keeps that state going through a trend: while
   * the high is refreshed by each new bar, the low stays pinned at the
   * oldest bar for the whole leg (and the reverse on the way down). A flat
   * stretch pins both. Random-walk input is the favourable case, where
   * rescans are rare.
   *
   * Slower than the block scan the batch tier runs; it is here because one
   * bar at a time is exactly what the streaming tier needs. See issue #147.
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  highestIdx = -1;
  highest = 0.0;
  lowestIdx = -1;
  lowest = 0.0;
  while (today <= endIdx) {
    tmpHigh = inReal[today];
    tmpLow = tmpHigh;
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inReal[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmpHigh = inReal[i];
        if (tmpHigh > highest) {
          highestIdx = i;
          highest = tmpHigh;
        }
      }
    } else if (tmpHigh >= highest) {
      highestIdx = today;
      highest = tmpHigh;
    }
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inReal[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmpLow = inReal[i];
        if (tmpLow < lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
    } else if (tmpLow <= lowest) {
      lowestIdx = today;
      lowest = tmpLow;
    }
    outMax[((outIdx * outStride) | 0)] = highest;
    outMin[((outIdx * outStride) | 0)] = lowest;
    outIdx += 1;
    trailingIdx += 1;
    today += 1;
  }
  /* Keep the outBegIdx relative to the
   * caller input before returning.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capX = today - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inReal = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
  }
  sp.highest = highest;
  sp.lowest = lowest;
  sp.trailingIdx = trailingIdx;
  sp.highestIdx = highestIdx;
  sp.lowestIdx = lowestIdx;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outMin = outMin[(outNBElement.value - 1) * outStride];
  sp.cur_outMax = outMax[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function minmaxOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMin: Float64Array,
  outMax: Float64Array,
): MinmaxStream {
  const sp = MinmaxStream.of();
  const retCode = minmaxOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINMAX openAndFill', inReal.length, startIdx, minmaxLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minmaxLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINMAX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINMAX openAndFill', retCode);
}

/** @internal */
export function minmaxOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MinmaxStream {
  const sp = MinmaxStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outMin = new Float64Array(1);
  const sink_outMax = new Float64Array(1);
  const retCode = minmaxOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outMin, sink_outMax, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINMAX open', inReal.length, startIdx, minmaxLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minmaxLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINMAX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINMAX open', retCode);
}

/** @internal */
export function minmaxOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MinmaxStream {
  optInTimePeriod = requireInt32('MINMAX open', 'timePeriod', optInTimePeriod);
  requireArgument('MINMAX open', 'real', inReal);
  requireHistory('MINMAX open', 'real', inReal.length);
  return minmaxOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function minmaxOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outMin: Float64Array,
  outMax: Float64Array,
  core: Core = Core.DEFAULT,
): MinmaxStream {
  optInTimePeriod = requireInt32('MINMAX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MINMAX openAndFill', 'real', inReal);
  requireHistory('MINMAX openAndFill', 'real', inReal.length);
  const guardLookback = minmaxLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINMAX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MINMAX openAndFill', inReal.length, guardLookback);
  requireOutput('MINMAX openAndFill', 'outMin', outMin, guardOutLen, Float64Array);
  requireOutput('MINMAX openAndFill', 'outMax', outMax, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outMin.buffer === inRealF64.buffer && outMin.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MINMAX openAndFill', 'outMin', 'real');
  }
  if (outMax.buffer === inRealF64.buffer && outMax.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MINMAX openAndFill', 'outMax', 'real');
  }
  if (outMin.buffer === outMax.buffer && outMin.byteOffset === outMax.byteOffset) {
    throw sharedMemory('MINMAX openAndFill', 'outMin', 'outMax');
  }
  if (guardOutLen > 0 && overlaps(outMin, inRealF64)) {
    throw sharedMemory('MINMAX openAndFill', 'outMin', 'real');
  }
  if (guardOutLen > 0 && overlaps(outMax, inRealF64)) {
    throw sharedMemory('MINMAX openAndFill', 'outMax', 'real');
  }
  if (guardOutLen > 0 && overlaps(outMin, outMax)) {
    throw sharedMemory('MINMAX openAndFill', 'outMin', 'outMax');
  }
  return minmaxOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outMin, outMax);
}

/**
 * Opens a live MINMAX stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link minmax} there.
 *
 * @param real - Warm-up history. Values scanned for the window min and max.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MinmaxOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minmaxLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { minmaxOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = minmaxOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function minmaxOpen(real: ArrayLike<number>, options?: MinmaxOptions): MinmaxStream {
  const o = minmaxOptionsOf('MINMAX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINMAX open', o.core);
  return minmaxOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link minmaxOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link minmax}.
 *
 * @param real - Warm-up history. Values scanned for the window min and max.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MinmaxOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link minmax} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minmaxLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { minmaxOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, outMin, outMax } = minmaxOpenAndFill(series, {
 *   timePeriod: 30,
 * });
 * // outMin[k] is the value at bar begIdx + k
 * ```
 */
export function minmaxOpenAndFill(real: ArrayLike<number>, options?: MinmaxOptions): MinmaxResult & { stream: MinmaxStream } {
  const o = minmaxOptionsOf('MINMAX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINMAX openAndFill', o.core);
  const capacity = fillCapacity(minmaxLookbackPositional(optInTimePeriod, core), real);
  const outMin = o.outMin === undefined ? new Float64Array(capacity) : o.outMin;
  const outMax = o.outMax === undefined ? new Float64Array(capacity) : o.outMax;
  const stream = minmaxOpenAndFillPositional(real, optInTimePeriod, outMin, outMax, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outMin: range.count === outMin.length ? outMin : outMin.subarray(0, range.count), outMax: range.count === outMax.length ? outMax : outMax.subarray(0, range.count) };
}
