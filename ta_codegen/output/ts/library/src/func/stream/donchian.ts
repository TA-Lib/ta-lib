// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, donchianLookbackPositional, donchianOptionsOf } from '../shared/donchian.ts';
import type { DonchianOptions, DonchianResult } from '../shared/donchian.ts';
import type { donchian } from '../batch/donchian.ts';

/**** Streaming API *****/

/* Using donchian_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live DONCHIAN stream: one value per closed bar, bit-identical to
 * {@link donchian} over the same series. Open it with {@link donchianOpen} or
 * {@link donchianOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/donchian](https://ta-lib.org/functions/donchian).
 */
export class DonchianStream {
  /** @internal */
  lowest: number = 0;
  /** @internal */
  highest: number = 0;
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
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): DonchianStream {
    return new DonchianStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link donchian} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('DONCHIAN advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link DonchianOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: DonchianOut): DonchianOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low)) {
      return donchianUpdateEvent(this, high, low, out);
    }
    donchianStepImpl(this, high, low);
    this.left = left - 1;
    if (out === undefined) {
      out = new DonchianOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link DonchianOut}
   *   when omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: DonchianOut): DonchianOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('DONCHIAN peek', 'DonchianOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low)) {
      throw nonFiniteBar('DONCHIAN peek', !finite(high) ? 'high' : 'low');
    }
    const sp = this;
    let highest = sp.highest;
    let highestIdx = sp.highestIdx;
    let lowest = sp.lowest;
    let lowestIdx = sp.lowestIdx;
    const xMask = sp.xMask;
    const today = sp.today;
    const pkSlot0 = today & xMask;
    const trailingIdx = sp.trailingIdx;
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      const term = trailingIdx & xMask;
      highest = term !== pkSlot0 ? sp.x_inHigh[term] : high;
      let i = trailingIdx;
      while (++i < today) {
        const tmpHigh = sp.x_inHigh[i & xMask];
        if (tmpHigh > highest) {
          highestIdx = i;
          highest = tmpHigh;
        }
      }
      if (i <= today) {
        if (high > highest) {
          highest = high;
        }
      }
    } else if (high >= highest) {
      highest = high;
    }
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      const term2 = trailingIdx & xMask;
      lowest = term2 !== pkSlot0 ? sp.x_inLow[term2] : low;
      let i = trailingIdx;
      while (++i < today) {
        const tmpLow = sp.x_inLow[i & xMask];
        if (tmpLow < lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
      if (i <= today) {
        if (low < lowest) {
          lowest = low;
        }
      }
    } else if (low <= lowest) {
      lowest = low;
    }
    const cur_outRealMiddleBand = (highest + lowest) / 2.0;
    if (out === undefined) {
      out = new DonchianOut();
    }
    out.outUpperBand = highest;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = lowest;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link DonchianOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: DonchianOut): DonchianOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('DONCHIAN value', 'DonchianOut');
    }
    if (out === undefined) {
      out = new DonchianOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): DonchianStream {
    const c = new DonchianStream();
    c.lowest = this.lowest;
    c.highest = this.highest;
    c.trailingIdx = this.trailingIdx;
    c.lowestIdx = this.lowestIdx;
    c.highestIdx = this.highestIdx;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inHigh = this.x_inHigh.slice();
    c.x_inLow = this.x_inLow.slice();
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one DONCHIAN bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class DonchianOut {
  /** Highest high of the window. */
  outUpperBand: number = NaN;
  /** Midpoint of the upper and lower bands. */
  outMiddleBand: number = NaN;
  /** Lowest low of the window. */
  outLowerBand: number = NaN;
}

function donchianUpdateEvent(sp: DonchianStream, high: number, low: number, out?: DonchianOut): DonchianOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('DONCHIAN update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('DONCHIAN update', 'DonchianOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('DONCHIAN update', !Number.isFinite(high) ? 'high' : 'low');
  }
  donchianStepImpl(sp, high, low);
  sp.left--;
  if (out === undefined) {
    out = new DonchianOut();
  }
  out.outUpperBand = sp.cur_outRealUpperBand;
  out.outMiddleBand = sp.cur_outRealMiddleBand;
  out.outLowerBand = sp.cur_outRealLowerBand;
  return out;
}

function donchianStepImpl(sp: DonchianStream, inHigh: number, inLow: number): void {
  const today = sp.today;
  const x_inHigh = sp.x_inHigh;
  const xMask = sp.xMask;
  const term = today & xMask;
  x_inHigh[term] = inHigh;
  const x_inLow = sp.x_inLow;
  x_inLow[term] = inLow;
  const trailingIdx = sp.trailingIdx;
  if (sp.highestIdx < trailingIdx) {
    const highest_ = x_inHigh[trailingIdx & xMask];
    let highest = highest_;
    let highestIdx = trailingIdx;
    let i = trailingIdx;
    while (++i <= today) {
      const tmpHigh = x_inHigh[i & xMask];
      if (tmpHigh > highest) {
        highestIdx = i;
        highest = tmpHigh;
      }
    }
    sp.highest = highest;
    sp.highestIdx = highestIdx;
  } else if (inHigh >= sp.highest) {
    sp.highestIdx = today;
    sp.highest = inHigh;
  }
  if (sp.lowestIdx < trailingIdx) {
    const lowest_ = x_inLow[trailingIdx & xMask];
    let i_ = trailingIdx;
    let lowest = lowest_;
    let lowestIdx = trailingIdx;
    while (++i_ <= today) {
      const tmpLow = x_inLow[i_ & xMask];
      if (tmpLow < lowest) {
        lowestIdx = i_;
        lowest = tmpLow;
      }
    }
    sp.lowest = lowest;
    sp.lowestIdx = lowestIdx;
  } else if (inLow <= sp.lowest) {
    sp.lowestIdx = today;
    sp.lowest = inLow;
  }
  const highest2 = sp.highest;
  sp.cur_outRealUpperBand = highest2;
  sp.cur_outRealLowerBand = sp.lowest;
  sp.cur_outRealMiddleBand = (highest2 + sp.lowest) / 2.0;
  sp.trailingIdx = trailingIdx + 1;
  sp.today = today + 1;
}

function donchianOpenImpl(
  sp: DonchianStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  let lowest = 0;
  let highest = 0;
  let tmpLow = 0;
  let tmpHigh = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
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
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  highestIdx = -1;
  highest = 0.0;
  lowestIdx = -1;
  lowest = 0.0;
  while (today <= endIdx) {
    tmpHigh = inHigh[today];
    tmpLow = inLow[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inHigh[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmpHigh = inHigh[i];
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
      lowest = inLow[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmpLow = inLow[i];
        if (tmpLow < lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
    } else if (tmpLow <= lowest) {
      lowestIdx = today;
      lowest = tmpLow;
    }
    outRealUpperBand[((outIdx * outStride) | 0)] = highest;
    outRealLowerBand[((outIdx * outStride) | 0)] = lowest;
    outRealMiddleBand[((outIdx * outStride) | 0)] = (highest + lowest) / 2.0;
    outIdx += 1;
    trailingIdx += 1;
    today += 1;
  }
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
  sp.lowest = lowest;
  sp.highest = highest;
  sp.trailingIdx = trailingIdx;
  sp.lowestIdx = lowestIdx;
  sp.highestIdx = highestIdx;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inHigh = capX_inHigh;
  sp.x_inLow = capX_inLow;
  sp.cur_outRealUpperBand = outRealUpperBand[(outNBElement.value - 1) * outStride];
  sp.cur_outRealMiddleBand = outRealMiddleBand[(outNBElement.value - 1) * outStride];
  sp.cur_outRealLowerBand = outRealLowerBand[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function donchianOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): DonchianStream {
  const sp = DonchianStream.of();
  const retCode = donchianOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DONCHIAN openAndFill', inHigh.length, startIdx, donchianLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && donchianLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('DONCHIAN openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('DONCHIAN openAndFill', retCode);
}

/** @internal */
export function donchianOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): DonchianStream {
  const sp = DonchianStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = donchianOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DONCHIAN open', inHigh.length, startIdx, donchianLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && donchianLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('DONCHIAN open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('DONCHIAN open', retCode);
}

/** @internal */
export function donchianOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): DonchianStream {
  optInTimePeriod = requireInt32('DONCHIAN open', 'timePeriod', optInTimePeriod);
  requireArgument('DONCHIAN open', 'prices.high', inHigh);
  requireHistory('DONCHIAN open', 'prices.high', inHigh.length);
  requireArgument('DONCHIAN open', 'prices.low', inLow);
  requireHistoryLength('DONCHIAN open', 'prices.low', inLow.length, inHigh.length);
  return donchianOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTimePeriod);
}

/** @internal */
export function donchianOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): DonchianStream {
  optInTimePeriod = requireInt32('DONCHIAN openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('DONCHIAN openAndFill', 'prices.high', inHigh);
  requireHistory('DONCHIAN openAndFill', 'prices.high', inHigh.length);
  requireArgument('DONCHIAN openAndFill', 'prices.low', inLow);
  const guardLookback = donchianLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DONCHIAN openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('DONCHIAN openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('DONCHIAN openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('DONCHIAN openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('DONCHIAN openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('DONCHIAN openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outRealUpperBand.buffer === inHighF64.buffer && outRealUpperBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'prices.high');
  }
  if (outRealUpperBand.buffer === inLowF64.buffer && outRealUpperBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'prices.low');
  }
  if (outRealMiddleBand.buffer === inHighF64.buffer && outRealMiddleBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (outRealMiddleBand.buffer === inLowF64.buffer && outRealMiddleBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (outRealLowerBand.buffer === inHighF64.buffer && outRealLowerBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outLowerBand', 'prices.high');
  }
  if (outRealLowerBand.buffer === inLowF64.buffer && outRealLowerBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outLowerBand', 'prices.low');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('DONCHIAN openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inHighF64)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inLowF64)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inHighF64)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inLowF64)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inHighF64)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outLowerBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inLowF64)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outLowerBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('DONCHIAN openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return donchianOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live DONCHIAN stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link donchian} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DonchianOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `donchianLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { donchianOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = donchianOpen({ high, low }, { timePeriod: 20 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function donchianOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: DonchianOptions): DonchianStream {
  requireArgument('DONCHIAN open', 'prices', prices);
  const o = donchianOptionsOf('DONCHIAN open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DONCHIAN open', o.core);
  return donchianOpenPositional(prices.high, prices.low, optInTimePeriod, core);
}

/**
 * {@link donchianOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link donchian}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DonchianOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link donchian} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `donchianLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { donchianOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = donchianOpenAndFill({ high, low }, { timePeriod: 20 });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function donchianOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: DonchianOptions): DonchianResult & { stream: DonchianStream } {
  requireArgument('DONCHIAN openAndFill', 'prices', prices);
  const o = donchianOptionsOf('DONCHIAN openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DONCHIAN openAndFill', o.core);
  const capacity = fillCapacity(donchianLookbackPositional(optInTimePeriod, core), prices.high, prices.low);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = donchianOpenAndFillPositional(prices.high, prices.low, optInTimePeriod, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
