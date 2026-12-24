// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, efiLookbackPositional, efiOptionsOf } from '../shared/efi.ts';
import type { EfiOptions, EfiResult } from '../shared/efi.ts';
import type { efi } from '../batch/efi.ts';

/**** Streaming API *****/

/**
 * A live EFI stream: one value per closed bar, bit-identical to {@link efi} over
 * the same series. Open it with {@link efiOpen} or {@link efiOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/efi](https://ta-lib.org/functions/efi).
 */
export class EfiStream {
  /** @internal */
  core: Core;
  // The first outRangeCount `update` cannot take its fast path at: 0 where a
  // period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  prevClose: number = 0;
  /** @internal */
  emaBeta2: number = 0;
  /** @internal */
  backMA: number = 0;
  /** @internal */
  emaK: number = 0;
  /** @internal */
  held: number = 0;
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
  static of(core: Core): EfiStream {
    return new EfiStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link efi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('EFI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param close - The bar's `close` value: Close price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(close: number, volume: number): number {
    if (this.outRangeCount >= this.nextEvent) {
      return +efiUpdateEvent(this, close, volume);
    }
    if (!Number.isFinite(close) || !Number.isFinite(volume)) {
      throw nonFiniteBar('EFI update', !Number.isFinite(close) ? 'close' : 'volume');
    }
    efiFastStepImpl(this, close, volume);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param close - The bar's `close` value: Close price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(close: number, volume: number): number {
    if (!Number.isFinite(close) || !Number.isFinite(volume)) {
      throw nonFiniteBar('EFI peek', !Number.isFinite(close) ? 'close' : 'volume');
    }
    const sp = this;
    const inClose = close;
    const inVolume = volume;
    let cur_outReal = 0;
    if (sp.nextEvent === 0) {
      let prevClose = sp.prevClose;
      let force = (inClose - prevClose) * inVolume;
      cur_outReal = force;
    } else {
      let backMA = sp.backMA;
      let held = sp.held;
      let prevClose = sp.prevClose;
      let tempReal = (inClose - prevClose) * inVolume;
      let tempK = sp.emaK * tempReal;
      let newMA = held + tempK;
      newMA = fma(sp.emaBeta2, backMA, newMA);
      cur_outReal = newMA;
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
  clone(): EfiStream {
    const c = new EfiStream(this.core);
    c.prevClose = this.prevClose;
    c.emaBeta2 = this.emaBeta2;
    c.backMA = this.backMA;
    c.emaK = this.emaK;
    c.held = this.held;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function efiUpdateEvent(sp: EfiStream, close: number, volume: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('EFI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(close) || !Number.isFinite(volume)) {
    throw nonFiniteBar('EFI update', !Number.isFinite(close) ? 'close' : 'volume');
  }
  efiStepImpl(sp, close, volume);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

function efiFastStepImpl(sp: EfiStream, inClose: number, inVolume: number): void {
  let tempReal = 0;
  let tempK = 0;
  let newMA = 0;
  tempReal = (inClose - sp.prevClose) * inVolume;
  sp.prevClose = inClose;
  tempK = sp.emaK * tempReal;
  newMA = sp.held + tempK;
  sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
  newMA = fma(sp.emaBeta2, sp.backMA, newMA);
  sp.backMA = sp.cur_outReal;
  sp.cur_outReal = newMA;
}

function efiStepImpl(sp: EfiStream, inClose: number, inVolume: number): void {
  if (sp.nextEvent === 0) {
    let force = 0;
    force = (inClose - sp.prevClose) * inVolume;
    sp.prevClose = inClose;
    sp.cur_outReal = force;
  } else {
    let tempReal = 0;
    let tempK = 0;
    let newMA = 0;
    tempReal = (inClose - sp.prevClose) * inVolume;
    sp.prevClose = inClose;
    tempK = sp.emaK * tempReal;
    newMA = sp.held + tempK;
    sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
    newMA = fma(sp.emaBeta2, sp.backMA, newMA);
    sp.backMA = sp.cur_outReal;
    sp.cur_outReal = newMA;
  }
}

function efiOpenImpl(
  sp: EfiStream,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  const historyLen = inClose.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inVolume.length !== inClose.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 13;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === 1) {
    let emaBeta2 = 0;
    let backMA = 0;
    let emaK = 0;
    let held = 0;
    let prevClose = 0;
    let force = 0;
    let today = 0;
    let outIdx = 0;
    let lookbackTotal = 0;
    /* Alexander Elder's Force Index (Trading for a Living, 1993): the one-bar
     * close-to-close move weighted by that bar's volume, then smoothed with an
     * EMA. Elder's 2-period reading is the short-term form and 13 the
     * intermediate-term one -- that is the parameter, not a second formula.
     *
     *    force[t] = ( close[t] - close[t-1] ) * volume[t]
     *    EFI      = EMA( force, optInTimePeriod )
     *
     * The arithmetic below is ema.c's with inReal[t] replaced by force[t], kept
     * in exactly that shape on purpose: the seed accumulates from 0.0 in the
     * same order, and the step is ema.c's. That order IS the
     * bit-exactness contract against the composed reference
     * in test_composite.c -- MOM, then MULT, then EMA -- so do not
     * tidy it. TRIX carries the same warning.
     *
     * Nothing on the data path divides by an input, so issue #112 is satisfied
     * structurally: a flat close gives force exactly 0.0 and output exactly
     * 0.0, and zero volume likewise. The only division is by the period, a
     * positive integer parameter.
     *
     * prevClose is carried in a scalar rather than re-read from inClose[t-1]
     * because the C API allows outReal to alias an input: at bar t the slot
     * holding close[t-1] may already have been overwritten by the output
     * written a bar earlier. cmou.c carries its trailing value for the same
     * reason.
     */
    /* Identify the minimum number of price bar needed
     * to calculate at least one output.
     */
    lookbackTotal = efiLookbackPositional(optInTimePeriod, core);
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
    /* No smoothing at a period of 1: the output is the raw Force Index.
     * Explicit because the recursion, at a beta of 0.0, does
     * not keep the sign of a -0.0 force: a down bar on zero volume.
     */
    outBegIdx.value = startIdx;
    outIdx = 0;
    today = startIdx;
    prevClose = inClose[today - 1];
    while (today <= endIdx) {
      force = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      outReal[((outIdx * outStride) | 0)] = force;
      outIdx = outIdx + 1;
      today = today + 1;
    }
    outNBElement.value = outIdx;
    sp.prevClose = prevClose;
    sp.emaBeta2 = emaBeta2;
    sp.backMA = backMA;
    sp.emaK = emaK;
    sp.held = held;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
    let prevMA = 0;
    let emaBeta2 = 0;
    let backMA = 0;
    let emaK = 0;
    let held = 0;
    let emaBackK = 0;
    let emaBeta = 0;
    let tempReal = 0;
    let tempK = 0;
    let newMA = 0;
    let prevClose = 0;
    let force = 0;
    let i = 0;
    let today = 0;
    let outIdx = 0;
    let lookbackTotal = 0;
    /* Alexander Elder's Force Index (Trading for a Living, 1993): the one-bar
     * close-to-close move weighted by that bar's volume, then smoothed with an
     * EMA. Elder's 2-period reading is the short-term form and 13 the
     * intermediate-term one -- that is the parameter, not a second formula.
     *
     *    force[t] = ( close[t] - close[t-1] ) * volume[t]
     *    EFI      = EMA( force, optInTimePeriod )
     *
     * The arithmetic below is ema.c's with inReal[t] replaced by force[t], kept
     * in exactly that shape on purpose: the seed accumulates from 0.0 in the
     * same order, and the step is ema.c's. That order IS the
     * bit-exactness contract against the composed reference
     * in test_composite.c -- MOM, then MULT, then EMA -- so do not
     * tidy it. TRIX carries the same warning.
     *
     * Nothing on the data path divides by an input, so issue #112 is satisfied
     * structurally: a flat close gives force exactly 0.0 and output exactly
     * 0.0, and zero volume likewise. The only division is by the period, a
     * positive integer parameter.
     *
     * prevClose is carried in a scalar rather than re-read from inClose[t-1]
     * because the C API allows outReal to alias an input: at bar t the slot
     * holding close[t-1] may already have been overwritten by the output
     * written a bar earlier. cmou.c carries its trailing value for the same
     * reason.
     */
    /* Identify the minimum number of price bar needed
     * to calculate at least one output.
     */
    lookbackTotal = efiLookbackPositional(optInTimePeriod, core);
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
    /* No smoothing at a period of 1: the output is the raw Force Index.
     * Explicit because the recursion, at a beta of 0.0, does
     * not keep the sign of a -0.0 force: a down bar on zero volume.
     */
    emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
    emaBeta2 = emaBeta * emaBeta;
    emaBackK = 1.0 - emaBeta2;
    emaK = emaBackK / (1.0 + emaBeta);
    emaBackK = emaBackK - emaK;
    outBegIdx.value = startIdx;
    if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
      prevClose = inClose[0];
      force = (inClose[1] - prevClose) * inVolume[1];
      prevClose = inClose[1];
      prevMA = force;
      today = 2;
    } else {
      /* The first EMA value is a simple average of the first 'period' force
       * values; it then seeds the recursion. This is ema.c's seeding applied
       * to the force series rather than to the input array.
       */
      today = startIdx - lookbackTotal + 1;
      prevClose = inClose[today - 1];
      i = optInTimePeriod;
      tempReal = 0.0;
      while (i-- > 0) {
        force = (inClose[today] - prevClose) * inVolume[today];
        prevClose = inClose[today];
        tempReal += force;
        today = today + 1;
      }
      prevMA = tempReal / optInTimePeriod;
    }
    held = emaBeta * prevMA;
    /* 0, taken from emaBeta: Go hands out registers by what is still in use
     * here, and a plain 0.0 has the paired loop swap its two sums every pass.
     */
    backMA = emaBeta * 0.0;
    while (today <= startIdx) {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = fma(emaBeta2, backMA, newMA);
      backMA = prevMA;
      prevMA = newMA;
      today = today + 1;
    }
    outReal[((0 * outStride) | 0)] = prevMA;
    outIdx = 1;
    while (today <= endIdx) {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = fma(emaBeta2, backMA, newMA);
      backMA = prevMA;
      prevMA = newMA;
      outReal[((outIdx * outStride) | 0)] = prevMA;
      outIdx = outIdx + 1;
      today = today + 1;
    }
    outNBElement.value = outIdx;
    sp.prevClose = prevClose;
    sp.emaBeta2 = emaBeta2;
    sp.backMA = backMA;
    sp.emaK = emaK;
    sp.held = held;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function efiOpenAndFillInternal(
  core: Core,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): EfiStream {
  const sp = EfiStream.of(core);
  const retCode = efiOpenImpl(sp, inClose, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EFI openAndFill', inClose.length, startIdx, efiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && efiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('EFI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('EFI openAndFill', retCode);
}

/** @internal */
export function efiOpenInternal(
  core: Core,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): EfiStream {
  const sp = EfiStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = efiOpenImpl(sp, inClose, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EFI open', inClose.length, startIdx, efiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && efiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('EFI open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('EFI open', retCode);
}

/** @internal */
export function efiOpenPositional(
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): EfiStream {
  optInTimePeriod = requireInt32('EFI open', 'timePeriod', optInTimePeriod);
  requireArgument('EFI open', 'prices.close', inClose);
  requireHistory('EFI open', 'prices.close', inClose.length);
  requireArgument('EFI open', 'prices.volume', inVolume);
  requireHistoryLength('EFI open', 'prices.volume', inVolume.length, inClose.length);
  return efiOpenInternal(core, float64(inClose), float64(inVolume), 0, optInTimePeriod);
}

/** @internal */
export function efiOpenAndFillPositional(
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): EfiStream {
  optInTimePeriod = requireInt32('EFI openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('EFI openAndFill', 'prices.close', inClose);
  requireHistory('EFI openAndFill', 'prices.close', inClose.length);
  requireArgument('EFI openAndFill', 'prices.volume', inVolume);
  const guardLookback = efiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('EFI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('EFI openAndFill', inClose.length, guardLookback);
  requireHistoryLength('EFI openAndFill', 'prices.volume', inVolume.length, inClose.length);
  requireOutput('EFI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('EFI openAndFill', 'outReal', 'prices.close');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('EFI openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('EFI openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('EFI openAndFill', 'outReal', 'prices.volume');
  }
  return efiOpenAndFillInternal(core, inCloseF64, inVolumeF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live EFI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link efi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `close`: Close price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EfiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `efiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { efiOpen } from 'ta-lib';
 *
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = efiOpen({ close, volume }, { timePeriod: 13 });
 * const peeked = stream.peek(100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 12345); // the bar closes
 * ```
 */
export function efiOpen(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: EfiOptions): EfiStream {
  requireArgument('EFI open', 'prices', prices);
  const o = efiOptionsOf('EFI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('EFI open', o.core);
  return efiOpenPositional(prices.close, prices.volume, optInTimePeriod, core);
}

/**
 * {@link efiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link efi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `close`: Close price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link EfiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link efi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `efiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { efiOpenAndFill } from 'ta-lib';
 *
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = efiOpenAndFill({ close, volume }, {
 *   timePeriod: 13,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function efiOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: EfiOptions): EfiResult & { stream: EfiStream } {
  requireArgument('EFI openAndFill', 'prices', prices);
  const o = efiOptionsOf('EFI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('EFI openAndFill', o.core);
  const capacity = fillCapacity(efiLookbackPositional(optInTimePeriod, core), prices.close, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = efiOpenAndFillPositional(prices.close, prices.volume, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
