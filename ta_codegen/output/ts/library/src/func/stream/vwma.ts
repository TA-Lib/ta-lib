// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, vwmaLookbackPositional, vwmaOptionsOf } from '../shared/vwma.ts';
import type { VwmaOptions, VwmaResult } from '../shared/vwma.ts';
import type { vwma } from '../batch/vwma.ts';

/**** Streaming API *****/

/**
 * A live VWMA stream: one value per closed bar, bit-identical to {@link vwma} over
 * the same series. Open it with {@link vwmaOpen} or {@link vwmaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vwma](https://ta-lib.org/functions/vwma).
 */
export class VwmaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  sumPV: number = 0;
  /** @internal */
  sumV: number = 0;
  /** @internal */
  zeroCount: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  ring_trailingIdx_inVolume: Float64Array = new Float64Array(1);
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
  static of(core: Core): VwmaStream {
    return new VwmaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link vwma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('VWMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number, volume: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('VWMA update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real) || !Number.isFinite(volume)) {
      throw nonFiniteBar('VWMA update', !Number.isFinite(real) ? 'real' : 'volume');
    }
    vwmaStepImpl(this, real, volume);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number, volume: number): number {
    if (!Number.isFinite(real) || !Number.isFinite(volume)) {
      throw nonFiniteBar('VWMA peek', !Number.isFinite(real) ? 'real' : 'volume');
    }
    const sp = this;
    const inReal = real;
    const inVolume = volume;
    let tempPV = 0;
    let tempV = 0;
    let tempReal = 0;
    let trailingVolume = 0;
    let cur_outReal = 0;
    let sumPV = sp.sumPV;
    let sumV = sp.sumV;
    let zeroCount = sp.zeroCount;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    tempReal = inReal * inVolume;
    sumPV += tempReal;
    sumV += inVolume;
    zeroCount += +(Math.abs(inVolume) <= 0.0);
    /* Read the trailing values before writing the output, since the caller
     * may pass the same buffer for an input and the output.
     */
    trailingVolume = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
    tempReal = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] * trailingVolume;
    /* Each branch writes its own output: a branch that only zeroes the sums
     * is if-converted into a mask on their dependency chain, hint or not.
     */
    if (zeroCount >= sp.optInTimePeriod) {
      /* Zero, then subtract the departing bar: a non-finite price times its
       * zero volume is NaN, not zero.
       */
      tempPV = 0.0;
      tempV = 0.0;
      cur_outReal = tempPV / sp.optInTimePeriod / (tempV / sp.optInTimePeriod);
    } else {
      /* Snapshot both sums before removing the trailing bar, mirroring the
       * add-new / snapshot / subtract-old order of TA_SMA. Up to the first
       * dead window, that order is what makes this bit-identical to
       * SMA(inReal*inVolume)/SMA(inVolume).
       */
      tempPV = sumPV;
      tempV = sumV;
      sumPV -= tempReal;
      sumV -= trailingVolume;
      cur_outReal = tempPV / sp.optInTimePeriod / (tempV / sp.optInTimePeriod);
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
  clone(): VwmaStream {
    const c = new VwmaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.sumPV = this.sumPV;
    c.sumV = this.sumV;
    c.zeroCount = this.zeroCount;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inReal = this.ring_trailingIdx_inReal.slice();
    c.ring_trailingIdx_inVolume = this.ring_trailingIdx_inVolume.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function vwmaStepImpl(sp: VwmaStream, inReal: number, inVolume: number): void {
  let tempPV = 0;
  let tempV = 0;
  let tempReal = 0;
  let trailingVolume = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  tempReal = inReal * inVolume;
  sp.sumPV += tempReal;
  sp.sumV += inVolume;
  sp.zeroCount += +(Math.abs(inVolume) <= 0.0);
  /* Read the trailing values before writing the output, since the caller
   * may pass the same buffer for an input and the output.
   */
  trailingVolume = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
  tempReal = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] * trailingVolume;
  /* Each branch writes its own output: a branch that only zeroes the sums
   * is if-converted into a mask on their dependency chain, hint or not.
   */
  if (sp.zeroCount >= sp.optInTimePeriod) {
    /* Zero, then subtract the departing bar: a non-finite price times its
     * zero volume is NaN, not zero.
     */
    tempPV = 0.0;
    tempV = 0.0;
    sp.sumPV = 0.0 - tempReal;
    sp.sumV = 0.0 - trailingVolume;
    sp.cur_outReal = tempPV / sp.optInTimePeriod / (tempV / sp.optInTimePeriod);
  } else {
    /* Snapshot both sums before removing the trailing bar, mirroring the
     * add-new / snapshot / subtract-old order of TA_SMA. Up to the first
     * dead window, that order is what makes this bit-identical to
     * SMA(inReal*inVolume)/SMA(inVolume).
     */
    tempPV = sp.sumPV;
    tempV = sp.sumV;
    sp.sumPV -= tempReal;
    sp.sumV -= trailingVolume;
    sp.cur_outReal = tempPV / sp.optInTimePeriod / (tempV / sp.optInTimePeriod);
  }
  sp.zeroCount -= +(Math.abs(trailingVolume) <= 0.0);
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  sp.ring_trailingIdx_inVolume[ringPosL_trailingIdx] = inVolume;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
}

function vwmaOpenImpl(
  sp: VwmaStream,
  inReal: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let sumPV = 0;
  let sumV = 0;
  let tempPV = 0;
  let tempV = 0;
  let tempReal = 0;
  let trailingVolume = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let zeroCount = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inVolume.length !== inReal.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = vwmaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.sumPV = 0;
    sp.sumV = 0;
    sp.zeroCount = 0;
    sp.ringPos_trailingIdx = 0;
    sp.ringCap_trailingIdx = 0;
    sp.ring_trailingIdx_inReal = new Float64Array(1);
    sp.ring_trailingIdx_inVolume = new Float64Array(1);
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    if (outStride === 0) {
      outReal[0] = inReal[historyLen - 1];
    } else {
      for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
        outReal[fillIdx] = inReal[fillLb + fillIdx];
      }
    }
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = (optInTimePeriod - 1);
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
  /* Add-up the initial period, except for the last value.
   *
   * The price*volume product is kept in its own statement so no compiler may
   * contract it into an FMA: that would make this function disagree with the
   * Rust/Java backends under the cross-language bitwise gate, and with the
   * two-TA_SMA composite reference.
   */
  sumPV = 0.0;
  sumV = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  /* Zero-volume bars in the window. Once they fill it both sums are exactly
   * zero, where add-then-subtract would leave the rounding residue of the bars
   * that departed, of either sign. The test is fabs(v) <= 0.0 rather than
   * == 0.0: the same result, NaN included, from one flag instead of two.
   */
  zeroCount = 0;
  i = trailingIdx;
  if (optInTimePeriod > 1) {
    while (i < startIdx) {
      tempReal = inReal[i] * inVolume[i];
      sumPV += tempReal;
      sumV += inVolume[i];
      zeroCount += +(Math.abs(inVolume[i]) <= 0.0);
      i = i + 1;
    }
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the inReal and
   * outReal to be the same buffer.
   */
  outIdx = 0;
  while (i <= endIdx) {
    tempReal = inReal[i] * inVolume[i];
    sumPV += tempReal;
    sumV += inVolume[i];
    zeroCount += +(Math.abs(inVolume[i]) <= 0.0);
    i = i + 1;
    /* Read the trailing values before writing the output, since the caller
     * may pass the same buffer for an input and the output.
     */
    trailingVolume = inVolume[trailingIdx];
    tempReal = inReal[trailingIdx] * trailingVolume;
    /* Each branch writes its own output: a branch that only zeroes the sums
     * is if-converted into a mask on their dependency chain, hint or not.
     */
    if (zeroCount >= optInTimePeriod) {
      /* Zero, then subtract the departing bar: a non-finite price times its
       * zero volume is NaN, not zero.
       */
      tempPV = 0.0;
      tempV = 0.0;
      sumPV = 0.0 - tempReal;
      sumV = 0.0 - trailingVolume;
      outReal[((outIdx * outStride) | 0)] = tempPV / optInTimePeriod / (tempV / optInTimePeriod);
    } else {
      /* Snapshot both sums before removing the trailing bar, mirroring the
       * add-new / snapshot / subtract-old order of TA_SMA. Up to the first
       * dead window, that order is what makes this bit-identical to
       * SMA(inReal*inVolume)/SMA(inVolume).
       */
      tempPV = sumPV;
      tempV = sumV;
      sumPV -= tempReal;
      sumV -= trailingVolume;
      outReal[((outIdx * outStride) | 0)] = tempPV / optInTimePeriod / (tempV / optInTimePeriod);
    }
    zeroCount -= +(Math.abs(trailingVolume) <= 0.0);
    trailingIdx = trailingIdx + 1;
    outIdx = outIdx + 1;
  }
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  const capRing_trailingIdx_inVolume = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inVolume.set(inVolume.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.sumPV = sumPV;
  sp.sumV = sumV;
  sp.zeroCount = zeroCount;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.ring_trailingIdx_inVolume = capRing_trailingIdx_inVolume;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function vwmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): VwmaStream {
  const sp = VwmaStream.of(core);
  const retCode = vwmaOpenImpl(sp, inReal, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VWMA openAndFill', inReal.length, startIdx, vwmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vwmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('VWMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('VWMA openAndFill', retCode);
}

/** @internal */
export function vwmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): VwmaStream {
  const sp = VwmaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = vwmaOpenImpl(sp, inReal, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VWMA open', inReal.length, startIdx, vwmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vwmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('VWMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('VWMA open', retCode);
}

/** @internal */
export function vwmaOpenPositional(
  inReal: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): VwmaStream {
  optInTimePeriod = requireInt32('VWMA open', 'timePeriod', optInTimePeriod);
  requireArgument('VWMA open', 'real', inReal);
  requireHistory('VWMA open', 'real', inReal.length);
  requireArgument('VWMA open', 'prices.volume', inVolume);
  requireHistoryLength('VWMA open', 'prices.volume', inVolume.length, inReal.length);
  return vwmaOpenInternal(core, float64(inReal), float64(inVolume), 0, optInTimePeriod);
}

/** @internal */
export function vwmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): VwmaStream {
  optInTimePeriod = requireInt32('VWMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('VWMA openAndFill', 'real', inReal);
  requireHistory('VWMA openAndFill', 'real', inReal.length);
  requireArgument('VWMA openAndFill', 'prices.volume', inVolume);
  const guardLookback = vwmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VWMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('VWMA openAndFill', inReal.length, guardLookback);
  requireHistoryLength('VWMA openAndFill', 'prices.volume', inVolume.length, inReal.length);
  requireOutput('VWMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('VWMA openAndFill', 'outReal', 'real');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('VWMA openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('VWMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('VWMA openAndFill', 'outReal', 'prices.volume');
  }
  return vwmaOpenAndFillInternal(core, inRealF64, inVolumeF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live VWMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link vwma} there.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VwmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vwmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { vwmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = vwmaOpen(series, { volume }, { timePeriod: 30 });
 * const peeked = stream.peek(100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 12345); // the bar closes
 * ```
 */
export function vwmaOpen(real: ArrayLike<number>, prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwmaOptions): VwmaStream {
  requireArgument('VWMA open', 'prices', prices);
  const o = vwmaOptionsOf('VWMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VWMA open', o.core);
  return vwmaOpenPositional(real, prices.volume, optInTimePeriod, core);
}

/**
 * {@link vwmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link vwma}.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link VwmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link vwma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vwmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { vwmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = vwmaOpenAndFill(series, { volume }, {
 *   timePeriod: 30,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function vwmaOpenAndFill(real: ArrayLike<number>, prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwmaOptions): VwmaResult & { stream: VwmaStream } {
  requireArgument('VWMA openAndFill', 'prices', prices);
  const o = vwmaOptionsOf('VWMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VWMA openAndFill', o.core);
  const capacity = fillCapacity(vwmaLookbackPositional(optInTimePeriod, core), real, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = vwmaOpenAndFillPositional(real, prices.volume, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
