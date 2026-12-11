// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, zigzagLookbackPositional, zigzagOptionsOf } from '../shared/zigzag.ts';
import type { ZigzagOptions, ZigzagResult } from '../shared/zigzag.ts';
import type { zigzag } from '../batch/zigzag.ts';

/**** Streaming API *****/

/**
 * A live ZIGZAG stream: one value per closed bar, bit-identical to {@link zigzag}
 * over the same series. Open it with {@link zigzagOpen} or
 * {@link zigzagOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/zigzag](https://ta-lib.org/functions/zigzag).
 */
export class ZigzagStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInSensitivity: number = 0;
  /** @internal */
  optInMinTrendLength: number = 0;
  /** @internal */
  trend: number = 0;
  /** @internal */
  barsSincePivot: number = 0;
  /** @internal */
  barIdx: number = 0;
  /** @internal */
  up: number = 0;
  /** @internal */
  dn: number = 0;
  /** @internal */
  pivot: number = 0;
  /** @internal */
  cur_outZigZag: number = 0;
  /** @internal */
  cur_outTrend: number = 0;
  /** @internal */
  cur_outPivotIdx: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): ZigzagStream {
    return new ZigzagStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link zigzag} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ZIGZAG advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link ZigzagOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: ZigzagOut): ZigzagOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ZIGZAG update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ZIGZAG update', 'ZigzagOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('ZIGZAG update', !Number.isFinite(high) ? 'high' : 'low');
    }
    zigzagStepImpl(this, high, low);
    this.outRangeCount++;
    if (out === undefined) {
      out = new ZigzagOut();
    }
    out.outZigZag = this.cur_outZigZag;
    out.outTrend = this.cur_outTrend;
    out.outPivotIdx = this.cur_outPivotIdx;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link ZigzagOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: ZigzagOut): ZigzagOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ZIGZAG peek', 'ZigzagOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('ZIGZAG peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let isExt = 0;
    let barIdx = sp.barIdx;
    let barsSincePivot = sp.barsSincePivot;
    let cur_outPivotIdx = 0;
    let cur_outTrend = 0;
    let cur_outZigZag = 0;
    let pivot = sp.pivot;
    let trend = sp.trend;
    /* The pivot's bar is barIdx - barsSincePivot. Both are carried: a stream
     * has no cursor to read a bar number from.
     */
    barsSincePivot = barsSincePivot + 1;
    barIdx = barIdx + 1;
    /* Reversal is tested BEFORE extension. On an outside bar that both makes
     * a new extreme and clears the threshold, the leg reverses and the old
     * pivot stays where it was; testing extension first would move the pivot
     * and lose the reversal, which is a whole leg of difference rather than a
     * rounding.
     */
    if (trend === -1) {
      if (inHigh >= pivot * sp.up && barsSincePivot >= sp.optInMinTrendLength) {
        trend = 1;
        pivot = inHigh;
        barsSincePivot = 0;
      } else {
        /* Ties extend: at an equal price the pivot moves to the later bar,
         * which only outPivotIdx shows.
         *
         * A select, not a branch: on moving prices the extension is taken
         * on a share of the bars no predictor follows.
         */
        isExt = +(inLow <= pivot);
        pivot = (pivot < inLow) ? pivot : inLow;
        barsSincePivot = barsSincePivot - ((isExt * barsSincePivot) | 0);
      }
    } else if (inLow <= pivot * sp.dn && barsSincePivot >= sp.optInMinTrendLength) {
      trend = -1;
      pivot = inLow;
      barsSincePivot = 0;
    } else {
      isExt = +(inHigh >= pivot);
      pivot = (pivot > inHigh) ? pivot : inHigh;
      barsSincePivot = barsSincePivot - ((isExt * barsSincePivot) | 0);
    }
    cur_outZigZag = pivot;
    cur_outTrend = trend;
    cur_outPivotIdx = barIdx - barsSincePivot;
    if (out === undefined) {
      out = new ZigzagOut();
    }
    out.outZigZag = cur_outZigZag;
    out.outTrend = cur_outTrend;
    out.outPivotIdx = cur_outPivotIdx;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link ZigzagOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: ZigzagOut): ZigzagOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ZIGZAG value', 'ZigzagOut');
    }
    if (out === undefined) {
      out = new ZigzagOut();
    }
    out.outZigZag = this.cur_outZigZag;
    out.outTrend = this.cur_outTrend;
    out.outPivotIdx = this.cur_outPivotIdx;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): ZigzagStream {
    const c = new ZigzagStream(this.core);
    c.optInSensitivity = this.optInSensitivity;
    c.optInMinTrendLength = this.optInMinTrendLength;
    c.trend = this.trend;
    c.barsSincePivot = this.barsSincePivot;
    c.barIdx = this.barIdx;
    c.up = this.up;
    c.dn = this.dn;
    c.pivot = this.pivot;
    c.cur_outZigZag = this.cur_outZigZag;
    c.cur_outTrend = this.cur_outTrend;
    c.cur_outPivotIdx = this.cur_outPivotIdx;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one ZIGZAG bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class ZigzagOut {
  /** Price of the swing extreme currently being tracked. */
  outZigZag: number = NaN;
  /** +1 while the leg is up, -1 while it is down. */
  outTrend: number = NaN;
  /** Absolute index, into the input, of the bar that extreme sits on. */
  outPivotIdx: number = NaN;
}

function zigzagStepImpl(sp: ZigzagStream, inHigh: number, inLow: number): void {
  let isExt = 0;
  /* The pivot's bar is barIdx - barsSincePivot. Both are carried: a stream
   * has no cursor to read a bar number from.
   */
  sp.barsSincePivot = sp.barsSincePivot + 1;
  sp.barIdx = sp.barIdx + 1;
  /* Reversal is tested BEFORE extension. On an outside bar that both makes
   * a new extreme and clears the threshold, the leg reverses and the old
   * pivot stays where it was; testing extension first would move the pivot
   * and lose the reversal, which is a whole leg of difference rather than a
   * rounding.
   */
  if (sp.trend === -1) {
    if (inHigh >= sp.pivot * sp.up && sp.barsSincePivot >= sp.optInMinTrendLength) {
      sp.trend = 1;
      sp.pivot = inHigh;
      sp.barsSincePivot = 0;
    } else {
      /* Ties extend: at an equal price the pivot moves to the later bar,
       * which only outPivotIdx shows.
       *
       * A select, not a branch: on moving prices the extension is taken
       * on a share of the bars no predictor follows.
       */
      isExt = +(inLow <= sp.pivot);
      sp.pivot = (sp.pivot < inLow) ? sp.pivot : inLow;
      sp.barsSincePivot = sp.barsSincePivot - ((isExt * sp.barsSincePivot) | 0);
    }
  } else if (inLow <= sp.pivot * sp.dn && sp.barsSincePivot >= sp.optInMinTrendLength) {
    sp.trend = -1;
    sp.pivot = inLow;
    sp.barsSincePivot = 0;
  } else {
    isExt = +(inHigh >= sp.pivot);
    sp.pivot = (sp.pivot > inHigh) ? sp.pivot : inHigh;
    sp.barsSincePivot = sp.barsSincePivot - ((isExt * sp.barsSincePivot) | 0);
  }
  sp.cur_outZigZag = sp.pivot;
  sp.cur_outTrend = sp.trend;
  sp.cur_outPivotIdx = sp.barIdx - sp.barsSincePivot;
}

function zigzagOpenImpl(
  sp: ZigzagStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInSensitivity: number,
  optInMinTrendLength: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outZigZag: Float64Array,
  outTrend: Int32Array,
  outPivotIdx: Int32Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let lookbackTotal = 0;
  let today = 0;
  let outIdx = 0;
  let trend = 0;
  let barsSincePivot = 0;
  let barIdx = 0;
  let isExt = 0;
  let s = 0;
  let up = 0;
  let dn = 0;
  let pivot = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInSensitivity === Core.REAL_DEFAULT) {
    optInSensitivity = 5.0;
  } else if (!(optInSensitivity >= 0e0 && optInSensitivity <= 1e2)) {
    return RetCode.BAD_PARAM;
  }
  if (optInMinTrendLength === Core.INTEGER_DEFAULT) {
    optInMinTrendLength = 1;
  } else if (optInMinTrendLength < 1 || optInMinTrendLength > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Percent in, fraction inside. Each factor is rounded once, here, rather
   * than rebuilt per bar: the threshold is `pivot * up` in binary64, which is
   * the expression order the oracle uses.
   */
  s = optInSensitivity / 100.0;
  up = 1.0 + s;
  dn = 1.0 - s;
  /* The seed: a down leg whose extreme is the low of the bar
   * optInMinTrendLength before the first output. Because the gate counts the
   * seed bar like every other pivot, the first reversal can fire exactly at
   * the first output bar, not one later.
   */
  today = startIdx - lookbackTotal;
  trend = -1;
  pivot = inLow[today];
  barIdx = today;
  barsSincePivot = 0;
  today = today + 1;
  outIdx = 0;
  while (today <= endIdx) {
    /* The pivot's bar is barIdx - barsSincePivot. Both are carried: a stream
     * has no cursor to read a bar number from.
     */
    barsSincePivot = barsSincePivot + 1;
    barIdx = barIdx + 1;
    /* Reversal is tested BEFORE extension. On an outside bar that both makes
     * a new extreme and clears the threshold, the leg reverses and the old
     * pivot stays where it was; testing extension first would move the pivot
     * and lose the reversal, which is a whole leg of difference rather than a
     * rounding.
     */
    if (trend === -1) {
      if (inHigh[today] >= pivot * up && barsSincePivot >= optInMinTrendLength) {
        trend = 1;
        pivot = inHigh[today];
        barsSincePivot = 0;
      } else {
        /* Ties extend: at an equal price the pivot moves to the later bar,
         * which only outPivotIdx shows.
         *
         * A select, not a branch: on moving prices the extension is taken
         * on a share of the bars no predictor follows.
         */
        isExt = +(inLow[today] <= pivot);
        pivot = (pivot < inLow[today]) ? pivot : inLow[today];
        barsSincePivot = barsSincePivot - ((isExt * barsSincePivot) | 0);
      }
    } else if (inLow[today] <= pivot * dn && barsSincePivot >= optInMinTrendLength) {
      trend = -1;
      pivot = inLow[today];
      barsSincePivot = 0;
    } else {
      isExt = +(inHigh[today] >= pivot);
      pivot = (pivot > inHigh[today]) ? pivot : inHigh[today];
      barsSincePivot = barsSincePivot - ((isExt * barsSincePivot) | 0);
    }
    if (today >= startIdx) {
      outZigZag[((outIdx * outStride) | 0)] = pivot;
      outTrend[((outIdx * outStride) | 0)] = trend;
      outPivotIdx[((outIdx * outStride) | 0)] = barIdx - barsSincePivot;
      outIdx = outIdx + 1;
    }
    today = today + 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.optInSensitivity = optInSensitivity;
  sp.optInMinTrendLength = optInMinTrendLength;
  sp.trend = trend;
  sp.barsSincePivot = barsSincePivot;
  sp.barIdx = barIdx;
  sp.up = up;
  sp.dn = dn;
  sp.pivot = pivot;
  sp.cur_outZigZag = outZigZag[(outNBElement.value - 1) * outStride];
  sp.cur_outTrend = outTrend[(outNBElement.value - 1) * outStride];
  sp.cur_outPivotIdx = outPivotIdx[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function zigzagOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInSensitivity: number,
  optInMinTrendLength: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outZigZag: Float64Array,
  outTrend: Int32Array,
  outPivotIdx: Int32Array,
): ZigzagStream {
  const sp = ZigzagStream.of(core);
  const retCode = zigzagOpenImpl(sp, inHigh, inLow, startIdx, optInSensitivity, optInMinTrendLength, outBegIdx, outNBElement, outZigZag, outTrend, outPivotIdx, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ZIGZAG openAndFill', inHigh.length, startIdx, zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core));
  }
  if (retCode === RetCode.BAD_PARAM && zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core) < 0) {
    throw rejectedParams('ZIGZAG openAndFill', PARAM_RANGES, optInSensitivity, optInMinTrendLength);
  }
  throw streamFailure('ZIGZAG openAndFill', retCode);
}

/** @internal */
export function zigzagOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInSensitivity: number,
  optInMinTrendLength: number,
): ZigzagStream {
  const sp = ZigzagStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outZigZag = new Float64Array(1);
  const sink_outTrend = new Int32Array(1);
  const sink_outPivotIdx = new Int32Array(1);
  const retCode = zigzagOpenImpl(sp, inHigh, inLow, startIdx, optInSensitivity, optInMinTrendLength, outBegIdx, outNBElement, sink_outZigZag, sink_outTrend, sink_outPivotIdx, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ZIGZAG open', inHigh.length, startIdx, zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core));
  }
  if (retCode === RetCode.BAD_PARAM && zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core) < 0) {
    throw rejectedParams('ZIGZAG open', PARAM_RANGES, optInSensitivity, optInMinTrendLength);
  }
  throw streamFailure('ZIGZAG open', retCode);
}

/** @internal */
export function zigzagOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInSensitivity: number,
  optInMinTrendLength: number,
  core: Core = Core.DEFAULT,
): ZigzagStream {
  optInSensitivity = requireReal('ZIGZAG open', 'sensitivity', optInSensitivity);
  optInMinTrendLength = requireInt32('ZIGZAG open', 'minTrendLength', optInMinTrendLength);
  requireArgument('ZIGZAG open', 'prices.high', inHigh);
  requireHistory('ZIGZAG open', 'prices.high', inHigh.length);
  requireArgument('ZIGZAG open', 'prices.low', inLow);
  requireHistoryLength('ZIGZAG open', 'prices.low', inLow.length, inHigh.length);
  return zigzagOpenInternal(core, float64(inHigh), float64(inLow), 0, optInSensitivity, optInMinTrendLength);
}

/** @internal */
export function zigzagOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInSensitivity: number,
  optInMinTrendLength: number,
  outZigZag: Float64Array,
  outTrend: Int32Array,
  outPivotIdx: Int32Array,
  core: Core = Core.DEFAULT,
): ZigzagStream {
  optInSensitivity = requireReal('ZIGZAG openAndFill', 'sensitivity', optInSensitivity);
  optInMinTrendLength = requireInt32('ZIGZAG openAndFill', 'minTrendLength', optInMinTrendLength);
  requireArgument('ZIGZAG openAndFill', 'prices.high', inHigh);
  requireHistory('ZIGZAG openAndFill', 'prices.high', inHigh.length);
  requireArgument('ZIGZAG openAndFill', 'prices.low', inLow);
  const guardLookback = zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core);
  if (guardLookback < 0) {
    throw rejectedParams('ZIGZAG openAndFill', PARAM_RANGES, optInSensitivity, optInMinTrendLength);
  }
  const guardOutLen = openFillCount('ZIGZAG openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ZIGZAG openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('ZIGZAG openAndFill', 'outZigZag', outZigZag, guardOutLen, Float64Array);
  requireOutput('ZIGZAG openAndFill', 'outTrend', outTrend, guardOutLen, Int32Array);
  requireOutput('ZIGZAG openAndFill', 'outPivotIdx', outPivotIdx, guardOutLen, Int32Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outZigZag.buffer === inHighF64.buffer && outZigZag.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'prices.high');
  }
  if (outZigZag.buffer === inLowF64.buffer && outZigZag.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'prices.low');
  }
  if (outTrend.buffer === inHighF64.buffer && outTrend.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outTrend', 'prices.high');
  }
  if (outTrend.buffer === inLowF64.buffer && outTrend.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outTrend', 'prices.low');
  }
  if (outPivotIdx.buffer === inHighF64.buffer && outPivotIdx.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outPivotIdx', 'prices.high');
  }
  if (outPivotIdx.buffer === inLowF64.buffer && outPivotIdx.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outPivotIdx', 'prices.low');
  }
  if (outZigZag.buffer === outTrend.buffer && outZigZag.byteOffset === outTrend.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'outTrend');
  }
  if (outZigZag.buffer === outPivotIdx.buffer && outZigZag.byteOffset === outPivotIdx.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'outPivotIdx');
  }
  if (outTrend.buffer === outPivotIdx.buffer && outTrend.byteOffset === outPivotIdx.byteOffset) {
    throw sharedMemory('ZIGZAG openAndFill', 'outTrend', 'outPivotIdx');
  }
  if (guardOutLen > 0 && overlaps(outZigZag, inHighF64)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outZigZag, inLowF64)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outTrend, inHighF64)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outTrend', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outTrend, inLowF64)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outTrend', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outPivotIdx, inHighF64)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outPivotIdx', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outPivotIdx, inLowF64)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outPivotIdx', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outZigZag, outTrend)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'outTrend');
  }
  if (guardOutLen > 0 && overlaps(outZigZag, outPivotIdx)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outZigZag', 'outPivotIdx');
  }
  if (guardOutLen > 0 && overlaps(outTrend, outPivotIdx)) {
    throw sharedMemory('ZIGZAG openAndFill', 'outTrend', 'outPivotIdx');
  }
  return zigzagOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInSensitivity, optInMinTrendLength, new MInteger(), new MInteger(), outZigZag, outTrend, outPivotIdx);
}

/**
 * Opens a live ZIGZAG stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link zigzag} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ZigzagOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `zigzagLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { zigzagOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = zigzagOpen({ high, low }, { sensitivity: 5, minTrendLength: 1 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function zigzagOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ZigzagOptions): ZigzagStream {
  requireArgument('ZIGZAG open', 'prices', prices);
  const o = zigzagOptionsOf('ZIGZAG open', options);
  const optInSensitivity = orDefault(o.sensitivity, Core.REAL_DEFAULT);
  const optInMinTrendLength = orDefault(o.minTrendLength, Core.INTEGER_DEFAULT);
  const core = coreOf('ZIGZAG open', o.core);
  return zigzagOpenPositional(prices.high, prices.low, optInSensitivity, optInMinTrendLength, core);
}

/**
 * {@link zigzagOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link zigzag}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ZigzagOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link zigzag} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `zigzagLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range, histories of different lengths or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { zigzagOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outZigZag,
 *   outTrend,
 *   outPivotIdx,
 * } = zigzagOpenAndFill({ high, low }, { sensitivity: 5, minTrendLength: 1 });
 * // outZigZag[k] is the value at bar begIdx + k
 * ```
 */
export function zigzagOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ZigzagOptions): ZigzagResult & { stream: ZigzagStream } {
  requireArgument('ZIGZAG openAndFill', 'prices', prices);
  const o = zigzagOptionsOf('ZIGZAG openAndFill', options);
  const optInSensitivity = orDefault(o.sensitivity, Core.REAL_DEFAULT);
  const optInMinTrendLength = orDefault(o.minTrendLength, Core.INTEGER_DEFAULT);
  const core = coreOf('ZIGZAG openAndFill', o.core);
  const capacity = fillCapacity(zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core), prices.high, prices.low);
  const outZigZag = o.outZigZag === undefined ? new Float64Array(capacity) : o.outZigZag;
  const outTrend = o.outTrend === undefined ? new Int32Array(capacity) : o.outTrend;
  const outPivotIdx = o.outPivotIdx === undefined ? new Int32Array(capacity) : o.outPivotIdx;
  const stream = zigzagOpenAndFillPositional(prices.high, prices.low, optInSensitivity, optInMinTrendLength, outZigZag, outTrend, outPivotIdx, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outZigZag: range.count === outZigZag.length ? outZigZag : outZigZag.subarray(0, range.count), outTrend: range.count === outTrend.length ? outTrend : outTrend.subarray(0, range.count), outPivotIdx: range.count === outPivotIdx.length ? outPivotIdx : outPivotIdx.subarray(0, range.count) };
}
