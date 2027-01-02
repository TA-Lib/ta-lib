// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, minmaxindexLookbackPositional, minmaxindexOptionsOf } from '../shared/minmaxindex.ts';
import type { MinmaxindexOptions, MinmaxindexResult } from '../shared/minmaxindex.ts';
import type { minmaxindex } from '../batch/minmaxindex.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MINMAXINDEX stream: one value per closed bar, bit-identical to
 * {@link minmaxindex} over the same series. Open it with {@link minmaxindexOpen}
 * or {@link minmaxindexOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minmaxindex](https://ta-lib.org/functions/minmaxindex).
 */
export class MinmaxindexStream {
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
  cur_outMinIdx: number = 0;
  /** @internal */
  cur_outMaxIdx: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MinmaxindexStream {
    return new MinmaxindexStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link minmaxindex} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('MINMAXINDEX advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Input series scanned for extremes.
   * @param out - Receives the outputs and is returned; a new {@link MinmaxindexOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: MinmaxindexOut): MinmaxindexOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(real)) {
      return minmaxindexUpdateEvent(this, real, out);
    }
    this.left = left - 1;
    if (out === undefined) {
      out = new MinmaxindexOut();
    }
    minmaxindexStepImpl(this, real, out);
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input series scanned for extremes.
   * @param out - Receives the outputs and is returned; a new {@link MinmaxindexOut}
   *   when omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: MinmaxindexOut): MinmaxindexOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MINMAXINDEX peek', 'MinmaxindexOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MINMAXINDEX peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tmpHigh = 0;
    let tmpLow = 0;
    let cur_outMaxIdx = 0;
    let cur_outMinIdx = 0;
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
        if (tmpHigh >= highest) {
          highestIdx = i;
          highest = tmpHigh;
        }
      }
      if (i <= sp.today) {
        tmpHigh = pkVal0;
        if (tmpHigh >= highest) {
          highestIdx = i;
        }
      }
    } else if (tmpHigh >= highest) {
      highestIdx = sp.today;
    }
    if (lowestIdx < sp.trailingIdx) {
      lowestIdx = sp.trailingIdx;
      lowest = ((lowestIdx & sp.xMask) !== pkSlot0) ? sp.x_inReal[lowestIdx & sp.xMask] : pkVal0;
      i = lowestIdx;
      while (++i < sp.today) {
        tmpLow = sp.x_inReal[i & sp.xMask];
        if (tmpLow <= lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
      if (i <= sp.today) {
        tmpLow = pkVal0;
        if (tmpLow <= lowest) {
          lowestIdx = i;
        }
      }
    } else if (tmpLow <= lowest) {
      lowestIdx = sp.today;
    }
    cur_outMaxIdx = highestIdx;
    cur_outMinIdx = lowestIdx;
    if (out === undefined) {
      out = new MinmaxindexOut();
    }
    out.outMinIdx = cur_outMinIdx;
    out.outMaxIdx = cur_outMaxIdx;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link MinmaxindexOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: MinmaxindexOut): MinmaxindexOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MINMAXINDEX value', 'MinmaxindexOut');
    }
    if (out === undefined) {
      out = new MinmaxindexOut();
    }
    out.outMinIdx = this.cur_outMinIdx;
    out.outMaxIdx = this.cur_outMaxIdx;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MinmaxindexStream {
    const c = new MinmaxindexStream();
    c.highest = this.highest;
    c.lowest = this.lowest;
    c.trailingIdx = this.trailingIdx;
    c.highestIdx = this.highestIdx;
    c.lowestIdx = this.lowestIdx;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inReal = this.x_inReal.slice();
    c.cur_outMinIdx = this.cur_outMinIdx;
    c.cur_outMaxIdx = this.cur_outMaxIdx;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one MINMAXINDEX bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class MinmaxindexOut {
  /** Absolute index (into real) of the window minimum. */
  outMinIdx: number = NaN;
  /** Absolute index (into real) of the window maximum. */
  outMaxIdx: number = NaN;
}

function minmaxindexUpdateEvent(sp: MinmaxindexStream, real: number, out?: MinmaxindexOut): MinmaxindexOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MINMAXINDEX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('MINMAXINDEX update', 'MinmaxindexOut');
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MINMAXINDEX update', 'real');
  }
  sp.left--;
  if (out === undefined) {
    out = new MinmaxindexOut();
  }
  minmaxindexStepImpl(sp, real, out);
  return out;
}

function minmaxindexStepImpl(sp: MinmaxindexStream, inReal: number, out: MinmaxindexOut): void {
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
      if (tmpHigh >= highest) {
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
      if (tmpLow <= lowest) {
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
  const cur_outMaxIdx = sp.highestIdx;
  sp.cur_outMaxIdx = cur_outMaxIdx;
  const cur_outMinIdx = sp.lowestIdx;
  sp.cur_outMinIdx = cur_outMinIdx;
  sp.trailingIdx = trailingIdx + 1;
  sp.today = today + 1;
  out.outMinIdx = cur_outMinIdx;
  out.outMaxIdx = cur_outMaxIdx;
}

function minmaxindexOpenImpl(
  sp: MinmaxindexStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMinIdx: Int32Array,
  outMaxIdx: Int32Array,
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
   * (The integer outputs can never share the real input's buffer —
   * different element type; issue #130.)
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
        if (tmpHigh >= highest) {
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
        if (tmpLow <= lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
    } else if (tmpLow <= lowest) {
      lowestIdx = today;
      lowest = tmpLow;
    }
    outMaxIdx[((outIdx * outStride) | 0)] = highestIdx;
    outMinIdx[((outIdx * outStride) | 0)] = lowestIdx;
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
  sp.cur_outMinIdx = outMinIdx[(outNBElement.value - 1) * outStride];
  sp.cur_outMaxIdx = outMaxIdx[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function minmaxindexOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMinIdx: Int32Array,
  outMaxIdx: Int32Array,
): MinmaxindexStream {
  const sp = MinmaxindexStream.of();
  const retCode = minmaxindexOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outMinIdx, outMaxIdx, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINMAXINDEX openAndFill', inReal.length, startIdx, minmaxindexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minmaxindexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINMAXINDEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINMAXINDEX openAndFill', retCode);
}

/** @internal */
export function minmaxindexOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MinmaxindexStream {
  const sp = MinmaxindexStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outMinIdx = new Int32Array(1);
  const sink_outMaxIdx = new Int32Array(1);
  const retCode = minmaxindexOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outMinIdx, sink_outMaxIdx, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINMAXINDEX open', inReal.length, startIdx, minmaxindexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minmaxindexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINMAXINDEX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINMAXINDEX open', retCode);
}

/** @internal */
export function minmaxindexOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MinmaxindexStream {
  optInTimePeriod = requireInt32('MINMAXINDEX open', 'timePeriod', optInTimePeriod);
  requireArgument('MINMAXINDEX open', 'real', inReal);
  requireHistory('MINMAXINDEX open', 'real', inReal.length);
  return minmaxindexOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function minmaxindexOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outMinIdx: Int32Array,
  outMaxIdx: Int32Array,
  core: Core = Core.DEFAULT,
): MinmaxindexStream {
  optInTimePeriod = requireInt32('MINMAXINDEX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MINMAXINDEX openAndFill', 'real', inReal);
  requireHistory('MINMAXINDEX openAndFill', 'real', inReal.length);
  const guardLookback = minmaxindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINMAXINDEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MINMAXINDEX openAndFill', inReal.length, guardLookback);
  requireOutput('MINMAXINDEX openAndFill', 'outMinIdx', outMinIdx, guardOutLen, Int32Array);
  requireOutput('MINMAXINDEX openAndFill', 'outMaxIdx', outMaxIdx, guardOutLen, Int32Array);
  const inRealF64 = float64(inReal);
  if (outMinIdx.buffer === inRealF64.buffer && outMinIdx.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MINMAXINDEX openAndFill', 'outMinIdx', 'real');
  }
  if (outMaxIdx.buffer === inRealF64.buffer && outMaxIdx.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MINMAXINDEX openAndFill', 'outMaxIdx', 'real');
  }
  if (outMinIdx.buffer === outMaxIdx.buffer && outMinIdx.byteOffset === outMaxIdx.byteOffset) {
    throw sharedMemory('MINMAXINDEX openAndFill', 'outMinIdx', 'outMaxIdx');
  }
  if (guardOutLen > 0 && overlaps(outMinIdx, inRealF64)) {
    throw sharedMemory('MINMAXINDEX openAndFill', 'outMinIdx', 'real');
  }
  if (guardOutLen > 0 && overlaps(outMaxIdx, inRealF64)) {
    throw sharedMemory('MINMAXINDEX openAndFill', 'outMaxIdx', 'real');
  }
  if (guardOutLen > 0 && overlaps(outMinIdx, outMaxIdx)) {
    throw sharedMemory('MINMAXINDEX openAndFill', 'outMinIdx', 'outMaxIdx');
  }
  return minmaxindexOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outMinIdx, outMaxIdx);
}

/**
 * Opens a live MINMAXINDEX stream over the warm-up history: `value()` starts at
 * the last history bar, bit-identical to {@link minmaxindex} there.
 *
 * @param real - Warm-up history. Input series scanned for extremes.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MinmaxindexOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minmaxindexLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { minmaxindexOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = minmaxindexOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function minmaxindexOpen(real: ArrayLike<number>, options?: MinmaxindexOptions): MinmaxindexStream {
  const o = minmaxindexOptionsOf('MINMAXINDEX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINMAXINDEX open', o.core);
  return minmaxindexOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link minmaxindexOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link minmaxindex}.
 *
 * @param real - Warm-up history. Input series scanned for extremes.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MinmaxindexOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link minmaxindex} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minmaxindexLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { minmaxindexOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outMinIdx,
 *   outMaxIdx,
 * } = minmaxindexOpenAndFill(series, { timePeriod: 30 });
 * // outMinIdx[k] is the value at bar begIdx + k
 * ```
 */
export function minmaxindexOpenAndFill(real: ArrayLike<number>, options?: MinmaxindexOptions): MinmaxindexResult & { stream: MinmaxindexStream } {
  const o = minmaxindexOptionsOf('MINMAXINDEX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINMAXINDEX openAndFill', o.core);
  const capacity = fillCapacity(minmaxindexLookbackPositional(optInTimePeriod, core), real);
  const outMinIdx = o.outMinIdx === undefined ? new Int32Array(capacity) : o.outMinIdx;
  const outMaxIdx = o.outMaxIdx === undefined ? new Int32Array(capacity) : o.outMaxIdx;
  const stream = minmaxindexOpenAndFillPositional(real, optInTimePeriod, outMinIdx, outMaxIdx, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outMinIdx: range.count === outMinIdx.length ? outMinIdx : outMinIdx.subarray(0, range.count), outMaxIdx: range.count === outMaxIdx.length ? outMaxIdx : outMaxIdx.subarray(0, range.count) };
}
