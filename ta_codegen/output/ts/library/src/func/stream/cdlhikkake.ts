// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { cdlhikkakeLookbackPositional, cdlhikkakeOptionsOf } from '../shared/cdlhikkake.ts';
import type { CdlhikkakeOptions, CdlhikkakeResult } from '../shared/cdlhikkake.ts';
import type { cdlhikkake } from '../batch/cdlhikkake.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live CDLHIKKAKE stream: one value per closed bar, bit-identical to
 * {@link cdlhikkake} over the same series. Open it with {@link cdlhikkakeOpen} or
 * {@link cdlhikkakeOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdlhikkake](https://ta-lib.org/functions/cdlhikkake).
 */
export class CdlhikkakeStream {
  /** @internal */
  patternResult: number = 0;
  /** @internal */
  cd: number = 0;
  /** @internal */
  savedHigh: number = 0;
  /** @internal */
  savedLow: number = 0;
  /** @internal */
  lag1_inHigh: number = 0;
  /** @internal */
  lag2_inHigh: number = 0;
  /** @internal */
  lag1_inLow: number = 0;
  /** @internal */
  lag2_inLow: number = 0;
  /** @internal */
  cur_outInteger: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): CdlhikkakeStream {
    return new CdlhikkakeStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cdlhikkake} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('CDLHIKKAKE advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(open: number, high: number, low: number, close: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(open) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return +cdlhikkakeUpdateEvent(this, open, high, low, close);
    }
    cdlhikkakeStepImpl(this, open, high, low, close);
    this.left = left - 1;
    return this.cur_outInteger;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(open: number, high: number, low: number, close: number): number {
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CDLHIKKAKE peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let cd = sp.cd;
    let cur_outInteger = 0;
    let patternResult = sp.patternResult;
    let savedHigh = sp.savedHigh;
    let savedLow = sp.savedLow;
    if (sp.lag1_inHigh < sp.lag2_inHigh &&
        sp.lag1_inLow > sp.lag2_inLow &&   /* 1st + 2nd: lower high and higher low */
        (inHigh < sp.lag1_inHigh &&
          inLow < sp.lag1_inLow ||         /* (bull) 3rd: lower high and lower low */
         inHigh > sp.lag1_inHigh &&
          inLow > sp.lag1_inLow))          /* (bear) 3rd: higher high and higher low */
    {
      patternResult = ((100 * ((inHigh < sp.lag1_inHigh) ? 1 : -1)) | 0);
      cur_outInteger = patternResult;
    } else if (cd > 0 &&
        (patternResult > 0 &&    /* search for confirmation if hikkake was no more than 3 bars ago */
          inClose > savedHigh || /* close higher than the high of 2nd */
         patternResult < 0 &&
          inClose < savedLow))   /* close lower than the low of 2nd */
    {
      cur_outInteger = patternResult + ((100 * ((patternResult > 0) ? 1 : -1)) | 0);
    } else {
      cur_outInteger = 0;
    }
    return cur_outInteger;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outInteger;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): CdlhikkakeStream {
    const c = new CdlhikkakeStream();
    c.patternResult = this.patternResult;
    c.cd = this.cd;
    c.savedHigh = this.savedHigh;
    c.savedLow = this.savedLow;
    c.lag1_inHigh = this.lag1_inHigh;
    c.lag2_inHigh = this.lag2_inHigh;
    c.lag1_inLow = this.lag1_inLow;
    c.lag2_inLow = this.lag2_inLow;
    c.cur_outInteger = this.cur_outInteger;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function cdlhikkakeUpdateEvent(sp: CdlhikkakeStream, open: number, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('CDLHIKKAKE update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('CDLHIKKAKE update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  cdlhikkakeStepImpl(sp, open, high, low, close);
  sp.left--;
  return sp.cur_outInteger;
}

function cdlhikkakeStepImpl(sp: CdlhikkakeStream, _inOpen: number, inHigh: number, inLow: number, inClose: number): void {
  const lag1_inHigh = sp.lag1_inHigh;
  if (lag1_inHigh < sp.lag2_inHigh && sp.lag1_inLow > sp.lag2_inLow && ((inHigh < lag1_inHigh && inLow < sp.lag1_inLow) || (inHigh > lag1_inHigh && inLow > sp.lag1_inLow))) {
    const patternResult = (100 * (inHigh < lag1_inHigh ? 1 : -1)) | 0;
    sp.patternResult = patternResult;
    sp.savedHigh = lag1_inHigh;
    sp.savedLow = sp.lag1_inLow;
    sp.cd = 4;
    sp.cur_outInteger = patternResult;
  } else if (sp.cd > 0 && ((sp.patternResult > 0 && inClose > sp.savedHigh) || (sp.patternResult < 0 && inClose < sp.savedLow))) {
    const patternResult2 = sp.patternResult;
    const cur_outInteger_ = patternResult2 + ((100 * (patternResult2 > 0 ? 1 : -1)) | 0);
    sp.cur_outInteger = cur_outInteger_;
    sp.cd = 0;
  } else {
    sp.cur_outInteger = 0;
  }
  if (sp.cd > 0) {
    sp.cd = sp.cd - 1;
  }
  sp.lag2_inHigh = lag1_inHigh;
  sp.lag1_inHigh = inHigh;
  sp.lag2_inLow = sp.lag1_inLow;
  sp.lag1_inLow = inLow;
}

function cdlhikkakeOpenImpl(
  sp: CdlhikkakeStream,
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let patternResult = 0;
  let cd = 0;
  let savedHigh = 0;
  let savedLow = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inHigh.length !== inOpen.length || inLow.length !== inOpen.length || inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  savedHigh = 0.0;
  savedLow = 0.0;
  /* Confirmation-window countdown + cached 2nd-candle high/low: the pattern
   * state carried without an absolute bar index.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdlhikkakeLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  cd = 0;
  patternResult = 0;
  i = startIdx - 3;
  while (i < startIdx) {
    /* copy here the pattern recognition code below */
    if (inHigh[i - 1] < inHigh[i - 2] &&
        inLow[i - 1] > inLow[i - 2] &&   /* 1st + 2nd: lower high and higher low */
        (inHigh[i] < inHigh[i - 1] &&
          inLow[i] < inLow[i - 1] ||     /* (bull) 3rd: lower high and lower low */
         inHigh[i] > inHigh[i - 1] &&
          inLow[i] > inLow[i - 1]))      /* (bear) 3rd: higher high and higher low */
    {
      patternResult = ((100 * ((inHigh[i] < inHigh[i - 1]) ? 1 : -1)) | 0);
      savedHigh = inHigh[i - 1];
      savedLow = inLow[i - 1];
      cd = 4;
    } else if (cd > 0 &&
        (patternResult > 0 &&       /* search for confirmation if hikkake was no more than 3 bars ago */
          inClose[i] > savedHigh || /* close higher than the high of 2nd */
         patternResult < 0 &&
          inClose[i] < savedLow))   /* close lower than the low of 2nd */
    {
      cd = 0;
    }
    if (cd > 0) {
      cd -= 1;
    }
    i += 1;
  }
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first and second candle: inside bar (2nd has lower high and higher low than 1st)
   * - third candle: lower high and lower low than 2nd (higher high and higher low than 2nd)
   * Confirmation could come in the next 3 days with:
   * - a day that closes higher than the high (lower than the low) of the 2nd candle
   */
  outIdx = 0;
  do {
    if (inHigh[i - 1] < inHigh[i - 2] &&
        inLow[i - 1] > inLow[i - 2] &&   /* 1st + 2nd: lower high and higher low */
        (inHigh[i] < inHigh[i - 1] &&
          inLow[i] < inLow[i - 1] ||     /* (bull) 3rd: lower high and lower low */
         inHigh[i] > inHigh[i - 1] &&
          inLow[i] > inLow[i - 1]))      /* (bear) 3rd: higher high and higher low */
    {
      patternResult = ((100 * ((inHigh[i] < inHigh[i - 1]) ? 1 : -1)) | 0);
      savedHigh = inHigh[i - 1];
      savedLow = inLow[i - 1];
      cd = 4;
      outInteger[((outIdx++ * outStride) | 0)] = patternResult;
    } else if (cd > 0 &&
        (patternResult > 0 &&       /* search for confirmation if hikkake was no more than 3 bars ago */
          inClose[i] > savedHigh || /* close higher than the high of 2nd */
         patternResult < 0 &&
          inClose[i] < savedLow))   /* close lower than the low of 2nd */
    {
      outInteger[((outIdx++ * outStride) | 0)] = patternResult + ((100 * ((patternResult > 0) ? 1 : -1)) | 0);
      cd = 0;
    } else {
      outInteger[((outIdx++ * outStride) | 0)] = 0;
    }
    if (cd > 0) {
      cd -= 1;
    }
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.patternResult = patternResult;
  sp.cd = cd;
  sp.savedHigh = savedHigh;
  sp.savedLow = savedLow;
  sp.lag1_inHigh = inHigh[historyLen - 1];
  sp.lag2_inHigh = inHigh[historyLen - 2];
  sp.lag1_inLow = inLow[historyLen - 1];
  sp.lag2_inLow = inLow[historyLen - 2];
  sp.cur_outInteger = outInteger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function cdlhikkakeOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): CdlhikkakeStream {
  const sp = CdlhikkakeStream.of();
  const retCode = cdlhikkakeOpenImpl(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outInteger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDLHIKKAKE openAndFill', inOpen.length, startIdx, cdlhikkakeLookbackPositional(core));
  }
  throw streamFailure('CDLHIKKAKE openAndFill', retCode);
}

/** @internal */
export function cdlhikkakeOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): CdlhikkakeStream {
  const sp = CdlhikkakeStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outInteger = new Int32Array(1);
  const retCode = cdlhikkakeOpenImpl(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outInteger, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDLHIKKAKE open', inOpen.length, startIdx, cdlhikkakeLookbackPositional(core));
  }
  throw streamFailure('CDLHIKKAKE open', retCode);
}

/** @internal */
export function cdlhikkakeOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): CdlhikkakeStream {
  requireArgument('CDLHIKKAKE open', 'prices.open', inOpen);
  requireHistory('CDLHIKKAKE open', 'prices.open', inOpen.length);
  requireArgument('CDLHIKKAKE open', 'prices.high', inHigh);
  requireArgument('CDLHIKKAKE open', 'prices.low', inLow);
  requireArgument('CDLHIKKAKE open', 'prices.close', inClose);
  requireHistoryLength('CDLHIKKAKE open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDLHIKKAKE open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDLHIKKAKE open', 'prices.close', inClose.length, inOpen.length);
  return cdlhikkakeOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function cdlhikkakeOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): CdlhikkakeStream {
  requireArgument('CDLHIKKAKE openAndFill', 'prices.open', inOpen);
  requireHistory('CDLHIKKAKE openAndFill', 'prices.open', inOpen.length);
  requireArgument('CDLHIKKAKE openAndFill', 'prices.high', inHigh);
  requireArgument('CDLHIKKAKE openAndFill', 'prices.low', inLow);
  requireArgument('CDLHIKKAKE openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('CDLHIKKAKE openAndFill', inOpen.length, cdlhikkakeLookbackPositional(core));
  requireHistoryLength('CDLHIKKAKE openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDLHIKKAKE openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDLHIKKAKE openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('CDLHIKKAKE openAndFill', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outInteger.buffer === inOpenF64.buffer && outInteger.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.open');
  }
  if (outInteger.buffer === inHighF64.buffer && outInteger.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.high');
  }
  if (outInteger.buffer === inLowF64.buffer && outInteger.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.low');
  }
  if (outInteger.buffer === inCloseF64.buffer && outInteger.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLHIKKAKE openAndFill', 'outInteger', 'prices.close');
  }
  return cdlhikkakeOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outInteger);
}

/**
 * Opens a live CDLHIKKAKE stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link cdlhikkake} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlhikkakeOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdlhikkakeLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input or
 *   histories of different lengths.
 *
 * @example
 * ```ts
 * import { cdlhikkakeOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = cdlhikkakeOpen({ open, high, low, close });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function cdlhikkakeOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CdlhikkakeOptions): CdlhikkakeStream {
  requireArgument('CDLHIKKAKE open', 'prices', prices);
  const o = cdlhikkakeOptionsOf('CDLHIKKAKE open', options);
  const core = coreOf('CDLHIKKAKE open', o.core);
  return cdlhikkakeOpenPositional(prices.open, prices.high, prices.low, prices.close, core);
}

/**
 * {@link cdlhikkakeOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link cdlhikkake}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CdlhikkakeOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cdlhikkake} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdlhikkakeLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input,
 *   histories of different lengths or a buffer too short, of the wrong type or
 *   starting where another buffer or a `Float64Array` input starts, or, on a history
 *   long enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { cdlhikkakeOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = cdlhikkakeOpenAndFill({ open, high, low, close });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cdlhikkakeOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CdlhikkakeOptions): CdlhikkakeResult & { stream: CdlhikkakeStream } {
  requireArgument('CDLHIKKAKE openAndFill', 'prices', prices);
  const o = cdlhikkakeOptionsOf('CDLHIKKAKE openAndFill', options);
  const core = coreOf('CDLHIKKAKE openAndFill', o.core);
  const capacity = fillCapacity(cdlhikkakeLookbackPositional(core), prices.open, prices.high, prices.low, prices.close);
  const outInteger = o.outInteger === undefined ? new Int32Array(capacity) : o.outInteger;
  const stream = cdlhikkakeOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, outInteger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outInteger.length ? outInteger : outInteger.subarray(0, range.count) };
}
