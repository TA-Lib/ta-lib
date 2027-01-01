// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, fractalLookbackPositional, fractalOptionsOf } from '../shared/fractal.ts';
import type { FractalOptions, FractalResult } from '../shared/fractal.ts';
import type { fractal } from '../batch/fractal.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live FRACTAL stream: one value per closed bar, bit-identical to
 * {@link fractal} over the same series. Open it with {@link fractalOpen} or
 * {@link fractalOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/fractal](https://ta-lib.org/functions/fractal).
 */
export class FractalStream {
  /** @internal */
  optInLeftBars: number = 0;
  /** @internal */
  optInRightBars: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inHigh: Float64Array = new Float64Array(1);
  /** @internal */
  win_i_inLow: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outSwingHigh: number = 0;
  /** @internal */
  cur_outSwingLow: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): FractalStream {
    return new FractalStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link fractal} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('FRACTAL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param out - Receives the outputs and is returned; a new {@link FractalOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: FractalOut): FractalOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low)) {
      return fractalUpdateEvent(this, high, low, out);
    }
    fractalStepImpl(this, high, low);
    this.left = left - 1;
    if (out === undefined) {
      out = new FractalOut();
    }
    out.outSwingHigh = this.cur_outSwingHigh;
    out.outSwingLow = this.cur_outSwingLow;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param out - Receives the outputs and is returned; a new {@link FractalOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: FractalOut): FractalOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('FRACTAL peek', 'FractalOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('FRACTAL peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let i = 0;
    let pivotHigh = 0;
    let pivotLow = 0;
    let otherHigh = 0;
    let otherLow = 0;
    let tempHigh = 0;
    let tempLow = 0;
    let cur_outSwingHigh = 0;
    let cur_outSwingLow = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkVal1 = 0;
    pkSlot0 = sp.winPos_i + sp.winCap_i;
    pkVal0 = inHigh;
    pkVal1 = inLow;
    pivotHigh = 0.0;
    pivotLow = 0.0;
    otherHigh = 0.0;
    otherLow = 0.0;
    for (i = sp.optInLeftBars + sp.optInRightBars; i >= 0; i -= 1) {
      tempHigh = (sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inHigh[sp.winPos_i + sp.winCap_i - i] : pkVal0;
      tempLow = (sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inLow[sp.winPos_i + sp.winCap_i - i] : pkVal1;
      if (i === sp.optInRightBars) {
        pivotHigh = tempHigh;
        pivotLow = tempLow;
      } else if (i === sp.optInLeftBars + sp.optInRightBars) {
        /* optInLeftBars is at least 1, so the oldest bar of the window is
         * never the pivot and always seeds the rest-of-window extrema.
         */
        otherHigh = tempHigh;
        otherLow = tempLow;
      } else {
        if (tempHigh > otherHigh) {
          otherHigh = tempHigh;
        }
        if (tempLow < otherLow) {
          otherLow = tempLow;
        }
      }
    }
    if (pivotHigh > otherHigh) {
      cur_outSwingHigh = 100;
    } else {
      cur_outSwingHigh = 0;
    }
    if (pivotLow < otherLow) {
      cur_outSwingLow = 100;
    } else {
      cur_outSwingLow = 0;
    }
    if (out === undefined) {
      out = new FractalOut();
    }
    out.outSwingHigh = cur_outSwingHigh;
    out.outSwingLow = cur_outSwingLow;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link FractalOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: FractalOut): FractalOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('FRACTAL value', 'FractalOut');
    }
    if (out === undefined) {
      out = new FractalOut();
    }
    out.outSwingHigh = this.cur_outSwingHigh;
    out.outSwingLow = this.cur_outSwingLow;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): FractalStream {
    const c = new FractalStream();
    c.optInLeftBars = this.optInLeftBars;
    c.optInRightBars = this.optInRightBars;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inHigh = this.win_i_inHigh.slice();
    c.win_i_inLow = this.win_i_inLow.slice();
    c.cur_outSwingHigh = this.cur_outSwingHigh;
    c.cur_outSwingLow = this.cur_outSwingLow;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one FRACTAL bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class FractalOut {
  /** 100 when the bar `rightBars` back is a strict swing high, 0 otherwise. */
  outSwingHigh: number = NaN;
  /** 100 when the bar `rightBars` back is a strict swing low, 0 otherwise. */
  outSwingLow: number = NaN;
}

function fractalUpdateEvent(sp: FractalStream, high: number, low: number, out?: FractalOut): FractalOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('FRACTAL update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('FRACTAL update', 'FractalOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('FRACTAL update', !Number.isFinite(high) ? 'high' : 'low');
  }
  fractalStepImpl(sp, high, low);
  sp.left--;
  if (out === undefined) {
    out = new FractalOut();
  }
  out.outSwingHigh = sp.cur_outSwingHigh;
  out.outSwingLow = sp.cur_outSwingLow;
  return out;
}

function fractalStepImpl(sp: FractalStream, inHigh: number, inLow: number): void {
  const winPos_i = sp.winPos_i;
  const term = winPos_i + sp.winCap_i;
  const win_i_inHigh = sp.win_i_inHigh;
  win_i_inHigh[term] = inHigh;
  const win_i_inLow = sp.win_i_inLow;
  win_i_inLow[term] = inLow;
  const term2 = sp.optInLeftBars + sp.optInRightBars;
  let pivotHigh = 0.0;
  let pivotLow = 0.0;
  let otherHigh = 0.0;
  let otherLow = 0.0;
  let i = 0;
  for (i = term2; i >= 0; i -= 1) {
    const tempHigh = win_i_inHigh[term - i];
    const tempLow = win_i_inLow[term - i];
    if (i === sp.optInRightBars) {
      pivotHigh = tempHigh;
      pivotLow = tempLow;
    } else if (i === term2) {
      otherHigh = tempHigh;
      otherLow = tempLow;
    } else {
      if (tempHigh > otherHigh) {
        otherHigh = tempHigh;
      }
      if (tempLow < otherLow) {
        otherLow = tempLow;
      }
    }
  }
  if (pivotHigh > otherHigh) {
    sp.cur_outSwingHigh = 100;
  } else {
    sp.cur_outSwingHigh = 0;
  }
  if (pivotLow < otherLow) {
    sp.cur_outSwingLow = 100;
  } else {
    sp.cur_outSwingLow = 0;
  }
  win_i_inHigh[winPos_i] = inHigh;
  win_i_inLow[winPos_i] = inLow;
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function fractalOpenImpl(
  sp: FractalStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInLeftBars: number,
  optInRightBars: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outSwingHigh: Int32Array,
  outSwingLow: Int32Array,
  outStride: number,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let pivotHigh = 0;
  let pivotLow = 0;
  let otherHigh = 0;
  let otherLow = 0;
  let tempHigh = 0;
  let tempLow = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInLeftBars === Core.INTEGER_DEFAULT) {
    optInLeftBars = 2;
  } else if (optInLeftBars < 1 || optInLeftBars > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInRightBars === Core.INTEGER_DEFAULT) {
    optInRightBars = 2;
  } else if (optInRightBars < 1 || optInRightBars > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = fractalLookbackPositional(optInLeftBars, optInRightBars, core);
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
    pivotHigh = 0.0;
    pivotLow = 0.0;
    otherHigh = 0.0;
    otherLow = 0.0;
    for (i = optInLeftBars + optInRightBars; i >= 0; i -= 1) {
      tempHigh = inHigh[today - i];
      tempLow = inLow[today - i];
      if (i === optInRightBars) {
        pivotHigh = tempHigh;
        pivotLow = tempLow;
      } else if (i === optInLeftBars + optInRightBars) {
        /* optInLeftBars is at least 1, so the oldest bar of the window is
         * never the pivot and always seeds the rest-of-window extrema.
         */
        otherHigh = tempHigh;
        otherLow = tempLow;
      } else {
        if (tempHigh > otherHigh) {
          otherHigh = tempHigh;
        }
        if (tempLow < otherLow) {
          otherLow = tempLow;
        }
      }
    }
    if (pivotHigh > otherHigh) {
      outSwingHigh[((outIdx * outStride) | 0)] = 100;
    } else {
      outSwingHigh[((outIdx * outStride) | 0)] = 0;
    }
    if (pivotLow < otherLow) {
      outSwingLow[((outIdx * outStride) | 0)] = 100;
    } else {
      outSwingLow[((outIdx * outStride) | 0)] = 0;
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_i = optInLeftBars + optInRightBars + 1;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inHigh = new Float64Array(2 * cap_i);
  capWin_i_inHigh.set(inHigh.subarray(historyLen - cap_i, historyLen), 0);
  const capWin_i_inLow = new Float64Array(2 * cap_i);
  capWin_i_inLow.set(inLow.subarray(historyLen - cap_i, historyLen), 0);
  sp.optInLeftBars = optInLeftBars;
  sp.optInRightBars = optInRightBars;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inHigh = capWin_i_inHigh;
  sp.win_i_inLow = capWin_i_inLow;
  sp.cur_outSwingHigh = outSwingHigh[(outNBElement.value - 1) * outStride];
  sp.cur_outSwingLow = outSwingLow[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function fractalOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInLeftBars: number,
  optInRightBars: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outSwingHigh: Int32Array,
  outSwingLow: Int32Array,
): FractalStream {
  const sp = FractalStream.of();
  const retCode = fractalOpenImpl(sp, core, inHigh, inLow, startIdx, optInLeftBars, optInRightBars, outBegIdx, outNBElement, outSwingHigh, outSwingLow, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FRACTAL openAndFill', inHigh.length, startIdx, fractalLookbackPositional(optInLeftBars, optInRightBars, core));
  }
  if (retCode === RetCode.BAD_PARAM && fractalLookbackPositional(optInLeftBars, optInRightBars, core) < 0) {
    throw rejectedParams('FRACTAL openAndFill', PARAM_RANGES, optInLeftBars, optInRightBars);
  }
  throw streamFailure('FRACTAL openAndFill', retCode);
}

/** @internal */
export function fractalOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInLeftBars: number,
  optInRightBars: number,
): FractalStream {
  const sp = FractalStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outSwingHigh = new Int32Array(1);
  const sink_outSwingLow = new Int32Array(1);
  const retCode = fractalOpenImpl(sp, core, inHigh, inLow, startIdx, optInLeftBars, optInRightBars, outBegIdx, outNBElement, sink_outSwingHigh, sink_outSwingLow, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FRACTAL open', inHigh.length, startIdx, fractalLookbackPositional(optInLeftBars, optInRightBars, core));
  }
  if (retCode === RetCode.BAD_PARAM && fractalLookbackPositional(optInLeftBars, optInRightBars, core) < 0) {
    throw rejectedParams('FRACTAL open', PARAM_RANGES, optInLeftBars, optInRightBars);
  }
  throw streamFailure('FRACTAL open', retCode);
}

/** @internal */
export function fractalOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInLeftBars: number,
  optInRightBars: number,
  core: Core = Core.DEFAULT,
): FractalStream {
  optInLeftBars = requireInt32('FRACTAL open', 'leftBars', optInLeftBars);
  optInRightBars = requireInt32('FRACTAL open', 'rightBars', optInRightBars);
  requireArgument('FRACTAL open', 'prices.high', inHigh);
  requireHistory('FRACTAL open', 'prices.high', inHigh.length);
  requireArgument('FRACTAL open', 'prices.low', inLow);
  requireHistoryLength('FRACTAL open', 'prices.low', inLow.length, inHigh.length);
  return fractalOpenInternal(core, float64(inHigh), float64(inLow), 0, optInLeftBars, optInRightBars);
}

/** @internal */
export function fractalOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInLeftBars: number,
  optInRightBars: number,
  outSwingHigh: Int32Array,
  outSwingLow: Int32Array,
  core: Core = Core.DEFAULT,
): FractalStream {
  optInLeftBars = requireInt32('FRACTAL openAndFill', 'leftBars', optInLeftBars);
  optInRightBars = requireInt32('FRACTAL openAndFill', 'rightBars', optInRightBars);
  requireArgument('FRACTAL openAndFill', 'prices.high', inHigh);
  requireHistory('FRACTAL openAndFill', 'prices.high', inHigh.length);
  requireArgument('FRACTAL openAndFill', 'prices.low', inLow);
  const guardLookback = fractalLookbackPositional(optInLeftBars, optInRightBars, core);
  if (guardLookback < 0) {
    throw rejectedParams('FRACTAL openAndFill', PARAM_RANGES, optInLeftBars, optInRightBars);
  }
  const guardOutLen = openFillCount('FRACTAL openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('FRACTAL openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('FRACTAL openAndFill', 'outSwingHigh', outSwingHigh, guardOutLen, Int32Array);
  requireOutput('FRACTAL openAndFill', 'outSwingLow', outSwingLow, guardOutLen, Int32Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outSwingHigh.buffer === inHighF64.buffer && outSwingHigh.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingHigh', 'prices.high');
  }
  if (outSwingHigh.buffer === inLowF64.buffer && outSwingHigh.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingHigh', 'prices.low');
  }
  if (outSwingLow.buffer === inHighF64.buffer && outSwingLow.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingLow', 'prices.high');
  }
  if (outSwingLow.buffer === inLowF64.buffer && outSwingLow.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingLow', 'prices.low');
  }
  if (outSwingHigh.buffer === outSwingLow.buffer && outSwingHigh.byteOffset === outSwingLow.byteOffset) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingHigh', 'outSwingLow');
  }
  if (guardOutLen > 0 && overlaps(outSwingHigh, inHighF64)) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingHigh', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outSwingHigh, inLowF64)) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingHigh', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outSwingLow, inHighF64)) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingLow', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outSwingLow, inLowF64)) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingLow', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outSwingHigh, outSwingLow)) {
    throw sharedMemory('FRACTAL openAndFill', 'outSwingHigh', 'outSwingLow');
  }
  return fractalOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInLeftBars, optInRightBars, new MInteger(), new MInteger(), outSwingHigh, outSwingLow);
}

/**
 * Opens a live FRACTAL stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link fractal} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FractalOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `fractalLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { fractalOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = fractalOpen({ high, low }, { leftBars: 2, rightBars: 2 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function fractalOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FractalOptions): FractalStream {
  requireArgument('FRACTAL open', 'prices', prices);
  const o = fractalOptionsOf('FRACTAL open', options);
  const optInLeftBars = orDefault(o.leftBars, Core.INTEGER_DEFAULT);
  const optInRightBars = orDefault(o.rightBars, Core.INTEGER_DEFAULT);
  const core = coreOf('FRACTAL open', o.core);
  return fractalOpenPositional(prices.high, prices.low, optInLeftBars, optInRightBars, core);
}

/**
 * {@link fractalOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link fractal}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link FractalOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link fractal} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `fractalLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { fractalOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outSwingHigh,
 *   outSwingLow,
 * } = fractalOpenAndFill({ high, low }, { leftBars: 2, rightBars: 2 });
 * // outSwingHigh[k] is the value at bar begIdx + k
 * ```
 */
export function fractalOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FractalOptions): FractalResult & { stream: FractalStream } {
  requireArgument('FRACTAL openAndFill', 'prices', prices);
  const o = fractalOptionsOf('FRACTAL openAndFill', options);
  const optInLeftBars = orDefault(o.leftBars, Core.INTEGER_DEFAULT);
  const optInRightBars = orDefault(o.rightBars, Core.INTEGER_DEFAULT);
  const core = coreOf('FRACTAL openAndFill', o.core);
  const capacity = fillCapacity(fractalLookbackPositional(optInLeftBars, optInRightBars, core), prices.high, prices.low);
  const outSwingHigh = o.outSwingHigh === undefined ? new Int32Array(capacity) : o.outSwingHigh;
  const outSwingLow = o.outSwingLow === undefined ? new Int32Array(capacity) : o.outSwingLow;
  const stream = fractalOpenAndFillPositional(prices.high, prices.low, optInLeftBars, optInRightBars, outSwingHigh, outSwingLow, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outSwingHigh: range.count === outSwingHigh.length ? outSwingHigh : outSwingHigh.subarray(0, range.count), outSwingLow: range.count === outSwingLow.length ? outSwingLow : outSwingLow.subarray(0, range.count) };
}
