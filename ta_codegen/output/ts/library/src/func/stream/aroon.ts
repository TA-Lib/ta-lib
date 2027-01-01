// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, aroonLookbackPositional, aroonOptionsOf } from '../shared/aroon.ts';
import type { AroonOptions, AroonResult } from '../shared/aroon.ts';
import type { aroon } from '../batch/aroon.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live AROON stream: one value per closed bar, bit-identical to {@link aroon}
 * over the same series. Open it with {@link aroonOpen} or
 * {@link aroonOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/aroon](https://ta-lib.org/functions/aroon).
 */
export class AroonStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  lowest: number = 0;
  /** @internal */
  highest: number = 0;
  /** @internal */
  factor: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  lowestIdx: number = 0;
  /** @internal */
  highestIdx: number = 0;
  /** @internal */
  today: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inHigh: Float64Array = new Float64Array(1);
  /** @internal */
  x_inLow: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outAroonDown: number = 0;
  /** @internal */
  cur_outAroonUp: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): AroonStream {
    return new AroonStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link aroon} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('AROON advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link AroonOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: AroonOut): AroonOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low)) {
      return aroonUpdateEvent(this, high, low, out);
    }
    this.left = left - 1;
    if (out === undefined) {
      out = new AroonOut();
    }
    aroonStepImpl(this, high, low, out);
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link AroonOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: AroonOut): AroonOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('AROON peek', 'AroonOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low)) {
      throw nonFiniteBar('AROON peek', !finite(high) ? 'high' : 'low');
    }
    const sp = this;
    let highest = sp.highest;
    let highestIdx = sp.highestIdx;
    let lowest = sp.lowest;
    let lowestIdx = sp.lowestIdx;
    const today = sp.today;
    const xMask = sp.xMask;
    const pkSlot0 = today & xMask;
    const trailingIdx = sp.trailingIdx;
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      const term = trailingIdx & xMask;
      lowest = term !== pkSlot0 ? sp.x_inLow[term] : low;
      let i = trailingIdx;
      while (++i < today) {
        const tmp = sp.x_inLow[i & xMask];
        if (tmp <= lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
      if (i <= today) {
        if (low <= lowest) {
          lowestIdx = i;
        }
      }
    } else if (low <= lowest) {
      lowestIdx = today;
    }
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      const term2 = trailingIdx & xMask;
      highest = term2 !== pkSlot0 ? sp.x_inHigh[term2] : high;
      let i = trailingIdx;
      while (++i < today) {
        const tmp2 = sp.x_inHigh[i & xMask];
        if (tmp2 >= highest) {
          highestIdx = i;
          highest = tmp2;
        }
      }
      if (i <= today) {
        if (high >= highest) {
          highestIdx = i;
        }
      }
    } else if (high >= highest) {
      highestIdx = today;
    }
    const optInTimePeriod = sp.optInTimePeriod;
    const factor = sp.factor;
    const cur_outAroonUp = factor * (optInTimePeriod - (today - highestIdx));
    const cur_outAroonDown = factor * (optInTimePeriod - (today - lowestIdx));
    if (out === undefined) {
      out = new AroonOut();
    }
    out.outAroonDown = cur_outAroonDown;
    out.outAroonUp = cur_outAroonUp;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link AroonOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: AroonOut): AroonOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('AROON value', 'AroonOut');
    }
    if (out === undefined) {
      out = new AroonOut();
    }
    out.outAroonDown = this.cur_outAroonDown;
    out.outAroonUp = this.cur_outAroonUp;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): AroonStream {
    const c = new AroonStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.lowest = this.lowest;
    c.highest = this.highest;
    c.factor = this.factor;
    c.trailingIdx = this.trailingIdx;
    c.lowestIdx = this.lowestIdx;
    c.highestIdx = this.highestIdx;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inHigh = this.x_inHigh.slice();
    c.x_inLow = this.x_inLow.slice();
    c.cur_outAroonDown = this.cur_outAroonDown;
    c.cur_outAroonUp = this.cur_outAroonUp;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one AROON bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class AroonOut {
  /** Recency of the lowest low (100 = it is the current bar, decaying as it ages) */
  outAroonDown: number = NaN;
  /** Recency of the highest high (100 = it is the current bar, decaying as it ages) */
  outAroonUp: number = NaN;
}

function aroonUpdateEvent(sp: AroonStream, high: number, low: number, out?: AroonOut): AroonOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('AROON update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('AROON update', 'AroonOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('AROON update', !Number.isFinite(high) ? 'high' : 'low');
  }
  if (out === undefined) {
    out = new AroonOut();
  }
  aroonStepImpl(sp, high, low, out);
  sp.left--;
  return out;
}

function aroonStepImpl(sp: AroonStream, inHigh: number, inLow: number, out: AroonOut): void {
  const today = sp.today;
  const x_inHigh = sp.x_inHigh;
  const xMask = sp.xMask;
  const term = today & xMask;
  x_inHigh[term] = inHigh;
  const x_inLow = sp.x_inLow;
  x_inLow[term] = inLow;
  const trailingIdx = sp.trailingIdx;
  if (sp.lowestIdx < trailingIdx) {
    const lowest_ = x_inLow[trailingIdx & xMask];
    let i = trailingIdx;
    let lowest = lowest_;
    let lowestIdx = trailingIdx;
    while (++i <= today) {
      const tmp = x_inLow[i & xMask];
      if (tmp <= lowest) {
        lowestIdx = i;
        lowest = tmp;
      }
    }
    sp.lowest = lowest;
    sp.lowestIdx = lowestIdx;
  } else if (inLow <= sp.lowest) {
    sp.lowestIdx = today;
    sp.lowest = inLow;
  }
  if (sp.highestIdx < trailingIdx) {
    const highest_ = x_inHigh[trailingIdx & xMask];
    let highest = highest_;
    let highestIdx = trailingIdx;
    let i_ = trailingIdx;
    while (++i_ <= today) {
      const tmp2 = x_inHigh[i_ & xMask];
      if (tmp2 >= highest) {
        highestIdx = i_;
        highest = tmp2;
      }
    }
    sp.highest = highest;
    sp.highestIdx = highestIdx;
  } else if (inHigh >= sp.highest) {
    sp.highestIdx = today;
    sp.highest = inHigh;
  }
  const optInTimePeriod = sp.optInTimePeriod;
  const factor = sp.factor;
  const cur_outAroonUp = factor * (optInTimePeriod - (today - sp.highestIdx));
  sp.cur_outAroonUp = cur_outAroonUp;
  const cur_outAroonDown = factor * (optInTimePeriod - (today - sp.lowestIdx));
  sp.cur_outAroonDown = cur_outAroonDown;
  sp.trailingIdx = trailingIdx + 1;
  sp.today = today + 1;
  out.outAroonDown = cur_outAroonDown;
  out.outAroonUp = cur_outAroonUp;
}

function aroonOpenImpl(
  sp: AroonStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outAroonDown: Float64Array,
  outAroonUp: Float64Array,
  outStride: number,
): RetCode {
  let lowest = 0;
  let highest = 0;
  let tmp = 0;
  let factor = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lowestIdx = 0;
  let highestIdx = 0;
  let today = 0;
  let i = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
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
  /* This function is using a speed optimized algorithm
   * for the min/max logic.
   *
   * You might want to first look at how TA_MIN/TA_MAX works
   * and this function will become easier to understand.
   */
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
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
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - optInTimePeriod;
  lowestIdx = -1;
  highestIdx = -1;
  lowest = 0.0;
  highest = 0.0;
  factor = 100.0 / optInTimePeriod;
  while (today <= endIdx) {
    /* Keep track of the lowestIdx */
    tmp = inLow[today];
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inLow[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmp = inLow[i];
        if (tmp <= lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = today;
      lowest = tmp;
    }
    /* Keep track of the highestIdx */
    tmp = inHigh[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inHigh[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmp = inHigh[i];
        if (tmp >= highest) {
          highestIdx = i;
          highest = tmp;
        }
      }
    } else if (tmp >= highest) {
      highestIdx = today;
      highest = tmp;
    }
    /* Note: Do not forget that input and output buffer can be the same,
     *       so writing to the output is the last thing being done here.
     */
    outAroonUp[((outIdx * outStride) | 0)] = factor * (optInTimePeriod - (today - highestIdx));
    outAroonDown[((outIdx * outStride) | 0)] = factor * (optInTimePeriod - (today - lowestIdx));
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
  const capX_inHigh = new Float64Array(physX);
  const capX_inLow = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inHigh[fillJ & (physX - 1)] = inHigh[fillJ];
    capX_inLow[fillJ & (physX - 1)] = inLow[fillJ];
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.lowest = lowest;
  sp.highest = highest;
  sp.factor = factor;
  sp.trailingIdx = trailingIdx;
  sp.lowestIdx = lowestIdx;
  sp.highestIdx = highestIdx;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inHigh = capX_inHigh;
  sp.x_inLow = capX_inLow;
  sp.cur_outAroonDown = outAroonDown[(outNBElement.value - 1) * outStride];
  sp.cur_outAroonUp = outAroonUp[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function aroonOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outAroonDown: Float64Array,
  outAroonUp: Float64Array,
): AroonStream {
  const sp = AroonStream.of();
  const retCode = aroonOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, outAroonDown, outAroonUp, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AROON openAndFill', inHigh.length, startIdx, aroonLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && aroonLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('AROON openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('AROON openAndFill', retCode);
}

/** @internal */
export function aroonOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): AroonStream {
  const sp = AroonStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outAroonDown = new Float64Array(1);
  const sink_outAroonUp = new Float64Array(1);
  const retCode = aroonOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outAroonDown, sink_outAroonUp, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AROON open', inHigh.length, startIdx, aroonLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && aroonLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('AROON open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('AROON open', retCode);
}

/** @internal */
export function aroonOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): AroonStream {
  optInTimePeriod = requireInt32('AROON open', 'timePeriod', optInTimePeriod);
  requireArgument('AROON open', 'prices.high', inHigh);
  requireHistory('AROON open', 'prices.high', inHigh.length);
  requireArgument('AROON open', 'prices.low', inLow);
  requireHistoryLength('AROON open', 'prices.low', inLow.length, inHigh.length);
  return aroonOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTimePeriod);
}

/** @internal */
export function aroonOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outAroonDown: Float64Array,
  outAroonUp: Float64Array,
  core: Core = Core.DEFAULT,
): AroonStream {
  optInTimePeriod = requireInt32('AROON openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('AROON openAndFill', 'prices.high', inHigh);
  requireHistory('AROON openAndFill', 'prices.high', inHigh.length);
  requireArgument('AROON openAndFill', 'prices.low', inLow);
  const guardLookback = aroonLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AROON openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('AROON openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('AROON openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('AROON openAndFill', 'outAroonDown', outAroonDown, guardOutLen, Float64Array);
  requireOutput('AROON openAndFill', 'outAroonUp', outAroonUp, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outAroonDown.buffer === inHighF64.buffer && outAroonDown.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('AROON openAndFill', 'outAroonDown', 'prices.high');
  }
  if (outAroonDown.buffer === inLowF64.buffer && outAroonDown.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('AROON openAndFill', 'outAroonDown', 'prices.low');
  }
  if (outAroonUp.buffer === inHighF64.buffer && outAroonUp.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('AROON openAndFill', 'outAroonUp', 'prices.high');
  }
  if (outAroonUp.buffer === inLowF64.buffer && outAroonUp.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('AROON openAndFill', 'outAroonUp', 'prices.low');
  }
  if (outAroonDown.buffer === outAroonUp.buffer && outAroonDown.byteOffset === outAroonUp.byteOffset) {
    throw sharedMemory('AROON openAndFill', 'outAroonDown', 'outAroonUp');
  }
  if (guardOutLen > 0 && overlaps(outAroonDown, inHighF64)) {
    throw sharedMemory('AROON openAndFill', 'outAroonDown', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outAroonDown, inLowF64)) {
    throw sharedMemory('AROON openAndFill', 'outAroonDown', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outAroonUp, inHighF64)) {
    throw sharedMemory('AROON openAndFill', 'outAroonUp', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outAroonUp, inLowF64)) {
    throw sharedMemory('AROON openAndFill', 'outAroonUp', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outAroonDown, outAroonUp)) {
    throw sharedMemory('AROON openAndFill', 'outAroonDown', 'outAroonUp');
  }
  return aroonOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outAroonDown, outAroonUp);
}

/**
 * Opens a live AROON stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link aroon} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AroonOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `aroonLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { aroonOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = aroonOpen({ high, low }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function aroonOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AroonOptions): AroonStream {
  requireArgument('AROON open', 'prices', prices);
  const o = aroonOptionsOf('AROON open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AROON open', o.core);
  return aroonOpenPositional(prices.high, prices.low, optInTimePeriod, core);
}

/**
 * {@link aroonOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link aroon}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AroonOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link aroon} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `aroonLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { aroonOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outAroonDown,
 *   outAroonUp,
 * } = aroonOpenAndFill({ high, low }, { timePeriod: 14 });
 * // outAroonDown[k] is the value at bar begIdx + k
 * ```
 */
export function aroonOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AroonOptions): AroonResult & { stream: AroonStream } {
  requireArgument('AROON openAndFill', 'prices', prices);
  const o = aroonOptionsOf('AROON openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AROON openAndFill', o.core);
  const capacity = fillCapacity(aroonLookbackPositional(optInTimePeriod, core), prices.high, prices.low);
  const outAroonDown = o.outAroonDown === undefined ? new Float64Array(capacity) : o.outAroonDown;
  const outAroonUp = o.outAroonUp === undefined ? new Float64Array(capacity) : o.outAroonUp;
  const stream = aroonOpenAndFillPositional(prices.high, prices.low, optInTimePeriod, outAroonDown, outAroonUp, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outAroonDown: range.count === outAroonDown.length ? outAroonDown : outAroonDown.subarray(0, range.count), outAroonUp: range.count === outAroonUp.length ? outAroonUp : outAroonUp.subarray(0, range.count) };
}
