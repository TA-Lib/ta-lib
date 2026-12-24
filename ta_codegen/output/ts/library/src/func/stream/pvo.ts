// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation, MAType, MATypes } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { MaStream, maOpenAndFillInternal } from '../stream/ma.ts';
import { PARAM_RANGES, pvoLookbackPositional, pvoOptionsOf } from '../shared/pvo.ts';
import type { PvoOptions, PvoResult } from '../shared/pvo.ts';
import type { pvo } from '../batch/pvo.ts';

/**** Streaming API *****/

/**
 * A live PVO stream: one value per closed bar, bit-identical to {@link pvo} over
 * the same series. Open it with {@link pvoOpen} or {@link pvoOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/pvo](https://ta-lib.org/functions/pvo).
 */
export class PvoStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInFastPeriod: number = 0;
  /** @internal */
  optInSlowPeriod: number = 0;
  /** @internal */
  optInMAType: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  slowLookback: number = 0;
  /** @internal */
  windowed: number = 0;
  /** @internal */
  zeroRun: number = 0;
  /** @internal */
  sub0!: MaStream;
  /** @internal */
  sub1!: MaStream;
  // Non-null where the fast path applies: the `sub` handles are then unset.
  /** @internal */
  arm: PvoArmStream | null = null;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): PvoStream {
    return new PvoStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link pvo} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('PVO advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(volume: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('PVO update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(volume)) {
      throw nonFiniteBar('PVO update', 'volume');
    }
    const arm = this.arm;
    if (arm === null) {
      pvoStepImpl(this, volume);
    } else {
      pvoArmStepImpl(arm, volume);
      this.cur_outReal = arm.cur_outReal;
    }
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(volume: number): number {
    if (!Number.isFinite(volume)) {
      throw nonFiniteBar('PVO peek', 'volume');
    }
    const sp = this;
    const inVolume = volume;
    const arm = sp.arm;
    if (arm !== null) {
      return arm.peek(inVolume);
    }
    let tempReal = 0;
    let cur_tempBuffer = 0;
    let cur_outReal = 0;
    cur_tempBuffer = sp.sub0.peek(inVolume);
    cur_outReal = sp.sub1.peek(inVolume);
    let slowLookback = sp.slowLookback;
    let windowed = sp.windowed;
    let zeroRun = sp.zeroRun;
    if (windowed !== 0) {
      zeroRun = (Math.abs(inVolume) <= 0.0) ? zeroRun + 1 : 0;
      tempReal = cur_outReal;
      if (zeroRun > slowLookback) {
        zeroRun = slowLookback;
        cur_outReal = 0.0;
      } else if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        cur_outReal = (cur_tempBuffer - tempReal) / tempReal * 100.0;
      } else {
        cur_outReal = 0.0;
      }
    } else {
      /* Calculate ((fast MA)-(slow MA))/(slow MA) in the output. */
      tempReal = cur_outReal;
      if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        cur_outReal = (cur_tempBuffer - tempReal) / tempReal * 100.0;
      } else {
        cur_outReal = 0.0;
      }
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
  clone(): PvoStream {
    const c = new PvoStream(this.core);
    c.optInFastPeriod = this.optInFastPeriod;
    c.optInSlowPeriod = this.optInSlowPeriod;
    c.optInMAType = this.optInMAType;
    c.cur_outReal = this.cur_outReal;
    c.slowLookback = this.slowLookback;
    c.windowed = this.windowed;
    c.zeroRun = this.zeroRun;
    if (this.arm === null) {
      c.sub0 = this.sub0.clone();
      c.sub1 = this.sub1.clone();
    } else {
      c.arm = this.arm.clone();
    }
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function pvoStepImpl(sp: PvoStream, inVolume: number): void {
  let tempReal = 0;
  let cur_tempBuffer = 0;
  let cur_outReal = 0;
  cur_tempBuffer = sp.sub0.update(inVolume);
  cur_outReal = sp.sub1.update(inVolume);
  let slowLookback = sp.slowLookback;
  let windowed = sp.windowed;
  let zeroRun = sp.zeroRun;
  if (windowed !== 0) {
    zeroRun = (Math.abs(inVolume) <= 0.0) ? zeroRun + 1 : 0;
    tempReal = cur_outReal;
    if (zeroRun > slowLookback) {
      zeroRun = slowLookback;
      cur_outReal = 0.0;
    } else if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
      cur_outReal = (cur_tempBuffer - tempReal) / tempReal * 100.0;
    } else {
      cur_outReal = 0.0;
    }
  } else {
    /* Calculate ((fast MA)-(slow MA))/(slow MA) in the output. */
    tempReal = cur_outReal;
    if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
      cur_outReal = (cur_tempBuffer - tempReal) / tempReal * 100.0;
    } else {
      cur_outReal = 0.0;
    }
  }
  sp.zeroRun = zeroRun;
  sp.cur_outReal = cur_outReal;
}

function pvoOpenImpl(
  sp: PvoStream,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let tempBuffer!: Float64Array;
  let tempReal = 0;
  let tempInteger = 0;
  const fastBeg = new MInteger();
  const fastNb = new MInteger();
  let offset = 0;
  let slowLookback = 0;
  let windowed = 0;
  let zeroRun = 0;
  let i = 0;
  const historyLen = inVolume.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.EMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInMAType === MAType.EMA) {
    const arm = PvoArmStream.of(core);
    const armCode = pvoArmOpenImpl(arm, inVolume, startIdx, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, outReal, outStride);
    if (armCode !== RetCode.SUCCESS) {
      return armCode;
    }
    sp.arm = arm;
    sp.optInFastPeriod = optInFastPeriod;
    sp.optInSlowPeriod = optInSlowPeriod;
    sp.optInMAType = optInMAType;
    sp.cur_outReal = arm.cur_outReal;
    return RetCode.SUCCESS;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Without this the fast MA below runs first, and its lookback is SMALLER
   * than pvo's own — so it reads the whole range and computes a result the
   * empty slow MA then discards. Observably identical (the slow MA's own early
   * return already yields 0,0 here), but it is the difference between "a range
   * that ends before the lookback reads nothing" being true of this function and
   * being false: with a caller-supplied inVolume that stops short of endIdx, that
   * discarded work is an out-of-bounds read. Pinned by the zero-length no-I/O
   * probe over every guarded core.
   */
  if (maLookbackPositional((optInSlowPeriod > optInFastPeriod ? optInSlowPeriod : optInFastPeriod), (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Allocate an intermediate buffer. */
  tempBuffer = new Float64Array(endIdx - startIdx + 1);
  /* Make sure slow is really slower than
   * the fast period! if not, swap...
   */
  if (optInSlowPeriod < optInFastPeriod) {
    /* swap */
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  /* Calculate the fast MA into the tempBuffer. */
  const sub0 = maOpenAndFillInternal(core, inVolume, startIdx, optInFastPeriod, (optInMAType as MAType), fastBeg, fastNb, tempBuffer);
  /* Calculate the slow MA into the output. */
  const sub1 = maOpenAndFillInternal(core, inVolume, startIdx, optInSlowPeriod, (optInMAType as MAType), outBegIdx, outNBElement, sc_outReal);
  /* fastNb - *outNBElement == slowBeg - fastBeg (the fast MA has at least as
   * many outputs), so tempBuffer[i+offset] is the fast MA at the same bar as
   * outReal[i], with a non-negative index. An empty slow MA skips the loop.
   */
  offset = fastNb.value - outNBElement.value;
  /* A windowed slow MA (SMA, WMA, TRIMA, HMA) over bars that are all exactly
   * zero is exactly zero, but its running sums leave residue there that
   * TA_IS_ZERO does not catch, and residue over residue is noise where 0 is
   * documented. zeroRun counts the trailing zero bars, held at slowLookback once
   * the window is dead. The recursive MA types really are nonzero on such a
   * window, so they keep the plain loop.
   */
  slowLookback = maLookbackPositional(optInSlowPeriod, (optInMAType as MAType), core);
  windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
  zeroRun = 0;
  for (i = outBegIdx.value - slowLookback; i < outBegIdx.value; i += 1) {
    zeroRun = (Math.abs(inVolume[i]) <= 0.0) ? zeroRun + 1 : 0;
  }
  if (windowed !== 0) {
    for (i = 0; i < outNBElement.value; i += 1) {
      zeroRun = (Math.abs(inVolume[outBegIdx.value + i]) <= 0.0) ? zeroRun + 1 : 0;
      tempReal = sc_outReal[i];
      if (zeroRun > slowLookback) {
        zeroRun = slowLookback;
        sc_outReal[i] = 0.0;
      } else if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        sc_outReal[i] = (tempBuffer[i + offset] - tempReal) / tempReal * 100.0;
      } else {
        sc_outReal[i] = 0.0;
      }
    }
  } else {
    /* Calculate ((fast MA)-(slow MA))/(slow MA) in the output. */
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = sc_outReal[i];
      if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        sc_outReal[i] = (tempBuffer[i + offset] - tempReal) / tempReal * 100.0;
      } else {
        sc_outReal[i] = 0.0;
      }
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInFastPeriod = optInFastPeriod;
  sp.optInSlowPeriod = optInSlowPeriod;
  sp.optInMAType = optInMAType;
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.slowLookback = slowLookback;
  sp.windowed = windowed;
  sp.zeroRun = zeroRun;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function pvoOpenAndFillInternal(
  core: Core,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): PvoStream {
  const sp = PvoStream.of(core);
  const retCode = pvoOpenImpl(sp, inVolume, startIdx, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PVO openAndFill', inVolume.length, startIdx, pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('PVO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  throw streamFailure('PVO openAndFill', retCode);
}

/** @internal */
export function pvoOpenInternal(
  core: Core,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
): PvoStream {
  const sp = PvoStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = pvoOpenImpl(sp, inVolume, startIdx, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PVO open', inVolume.length, startIdx, pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('PVO open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  throw streamFailure('PVO open', retCode);
}

/** @internal */
export function pvoOpenPositional(
  inVolume: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): PvoStream {
  optInFastPeriod = requireInt32('PVO open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('PVO open', 'slowPeriod', optInSlowPeriod);
  optInMAType = requireInt32('PVO open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('PVO open', 'prices.volume', inVolume);
  requireHistory('PVO open', 'prices.volume', inVolume.length);
  return pvoOpenInternal(core, float64(inVolume), 0, optInFastPeriod, optInSlowPeriod, optInMAType);
}

/** @internal */
export function pvoOpenAndFillPositional(
  inVolume: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): PvoStream {
  optInFastPeriod = requireInt32('PVO openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('PVO openAndFill', 'slowPeriod', optInSlowPeriod);
  optInMAType = requireInt32('PVO openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('PVO openAndFill', 'prices.volume', inVolume);
  requireHistory('PVO openAndFill', 'prices.volume', inVolume.length);
  const guardLookback = pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('PVO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  const guardOutLen = openFillCount('PVO openAndFill', inVolume.length, guardLookback);
  requireOutput('PVO openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('PVO openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('PVO openAndFill', 'outReal', 'prices.volume');
  }
  return pvoOpenAndFillInternal(core, inVolumeF64, 0, optInFastPeriod, optInSlowPeriod, optInMAType, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live PVO stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link pvo} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PvoOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `pvoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { MAType, pvoOpen } from 'ta-lib';
 *
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = pvoOpen({ volume }, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   maType: MAType.EMA,
 * });
 * const peeked = stream.peek(12345); // a forming bar: commits nothing
 * const updated = stream.update(12345); // the bar closes
 * ```
 */
export function pvoOpen(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: PvoOptions): PvoStream {
  requireArgument('PVO open', 'prices', prices);
  const o = pvoOptionsOf('PVO open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('PVO open', o.core);
  return pvoOpenPositional(prices.volume, optInFastPeriod, optInSlowPeriod, optInMAType, core);
}

/**
 * {@link pvoOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link pvo}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link PvoOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link pvo} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `pvoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, pvoOpenAndFill } from 'ta-lib';
 *
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = pvoOpenAndFill({ volume }, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   maType: MAType.EMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function pvoOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: PvoOptions): PvoResult & { stream: PvoStream } {
  requireArgument('PVO openAndFill', 'prices', prices);
  const o = pvoOptionsOf('PVO openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('PVO openAndFill', o.core);
  const capacity = fillCapacity(pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType, core), prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = pvoOpenAndFillPositional(prices.volume, optInFastPeriod, optInSlowPeriod, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

class PvoArmStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInFastPeriod: number = 0;
  /** @internal */
  optInSlowPeriod: number = 0;
  /** @internal */
  optInMAType: number = 0;
  /** @internal */
  _eFastK: number = 0;
  /** @internal */
  _eSlowK: number = 0;
  /** @internal */
  _eFast: number = 0;
  /** @internal */
  _eSlow: number = 0;
  /** @internal */
  _eFastBeta: number = 0;
  /** @internal */
  _eSlowBeta: number = 0;
  /** @internal */
  cur_outReal: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): PvoArmStream {
    return new PvoArmStream(core);
  }

  peek(volume: number): number {
    const sp = this;
    const inVolume = volume;
    let _eX = 0;
    let _eFast = sp._eFast;
    let _eSlow = sp._eSlow;
    let cur_outReal = 0;
    _eX = inVolume;
    _eFast = fma(sp._eFastBeta, _eFast, sp._eFastK * _eX);
    _eSlow = fma(sp._eSlowBeta, _eSlow, sp._eSlowK * _eX);
    if (!((-0.00000000000001 < _eSlow) && (_eSlow < 0.00000000000001))) {
      cur_outReal = (_eFast - _eSlow) / _eSlow * 100.0;
    } else {
      cur_outReal = 0.0;
    }
    return cur_outReal;
  }

  clone(): PvoArmStream {
    const c = new PvoArmStream(this.core);
    c.optInFastPeriod = this.optInFastPeriod;
    c.optInSlowPeriod = this.optInSlowPeriod;
    c.optInMAType = this.optInMAType;
    c._eFastK = this._eFastK;
    c._eSlowK = this._eSlowK;
    c._eFast = this._eFast;
    c._eSlow = this._eSlow;
    c._eFastBeta = this._eFastBeta;
    c._eSlowBeta = this._eSlowBeta;
    c.cur_outReal = this.cur_outReal;
    return c;
  }
}

function pvoArmStepImpl(sp: PvoArmStream, inVolume: number): void {
  let _eX = 0;
  _eX = inVolume;
  sp._eFast = fma(sp._eFastBeta, sp._eFast, sp._eFastK * _eX);
  sp._eSlow = fma(sp._eSlowBeta, sp._eSlow, sp._eSlowK * _eX);
  if (!((-0.00000000000001 < sp._eSlow) && (sp._eSlow < 0.00000000000001))) {
    sp.cur_outReal = (sp._eFast - sp._eSlow) / sp._eSlow * 100.0;
  } else {
    sp.cur_outReal = 0.0;
  }
}

function pvoArmOpenImpl(
  sp: PvoArmStream,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let tempInteger = 0;
  let _eFastK = 0;
  let _eSlowK = 0;
  let _eFast = 0;
  let _eSlow = 0;
  let _eX = 0;
  let _eFastBeta = 0;
  let _eSlowBeta = 0;
  let _eN = 0;
  let _eToday = 0;
  let _eFastToday = 0;
  let _eSlowToday = 0;
  let _eSlowStart = 0;
  let _eOutIdx = 0;
  const historyLen = inVolume.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.EMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Without this the fast MA below runs first, and its lookback is SMALLER
   * than pvo's own — so it reads the whole range and computes a result the
   * empty slow MA then discards. Observably identical (the slow MA's own early
   * return already yields 0,0 here), but it is the difference between "a range
   * that ends before the lookback reads nothing" being true of this function and
   * being false: with a caller-supplied inVolume that stops short of endIdx, that
   * discarded work is an out-of-bounds read. Pinned by the zero-length no-I/O
   * probe over every guarded core.
   */
  if (maLookbackPositional((optInSlowPeriod > optInFastPeriod ? optInSlowPeriod : optInFastPeriod), (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* EMA fast path: both recursions in one loop, no buffer. Agrees
   * with the general path, to rounding, only while each EMA is seeded on
   * the bar TA_EMA seeds it: under SMA_SEED the fast EMA starts earlier
   * than the slow one, and a shared seed bar would change every output.
   */
  if (optInSlowPeriod < optInFastPeriod) {
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  _eFastBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  _eFastK = 1.0 - _eFastBeta;
  if (_eFastBeta < 0.5) {
    _eFastBeta = 1.0 - _eFastK;
  }
  _eSlowBeta = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  _eSlowK = 1.0 - _eSlowBeta;
  if (_eSlowBeta < 0.5) {
    _eSlowBeta = 1.0 - _eSlowK;
  }
  _eFastToday = emaLookbackPositional(optInFastPeriod, core);
  if (_eFastToday < startIdx) {
    _eFastToday = startIdx;
  }
  _eFastToday -= emaLookbackPositional(optInFastPeriod, core);
  _eSlowStart = emaLookbackPositional(optInSlowPeriod, core);
  if (_eSlowStart < startIdx) {
    _eSlowStart = startIdx;
  }
  _eSlowToday = _eSlowStart - emaLookbackPositional(optInSlowPeriod, core);
  /* The first-bar seed: both EMA start on inVolume[0], as each does in
   * the general path.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    _eFast = inVolume[0];
    _eSlow = inVolume[0];
    _eToday = 1;
    while (_eToday <= _eSlowStart) {
      _eX = inVolume[_eToday++];
      {
        const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * _eX;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        _eFast = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * _eX;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        _eSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  } else {
    _eFast = 0.0;
    for (_eN = 0; _eN < optInFastPeriod; _eN += 1) {
      _eFast += inVolume[_eFastToday++];
    }
    _eFast = _eFast / optInFastPeriod;
    while (_eFastToday <= _eSlowStart) {
      {
        const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * inVolume[_eFastToday++];
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        _eFast = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    _eSlow = 0.0;
    for (_eN = 0; _eN < optInSlowPeriod; _eN += 1) {
      _eSlow += inVolume[_eSlowToday++];
    }
    _eSlow = _eSlow / optInSlowPeriod;
    while (_eSlowToday <= _eSlowStart) {
      {
        const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * inVolume[_eSlowToday++];
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        _eSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  }
  _eOutIdx = 0;
  if (!((-0.00000000000001 < _eSlow) && (_eSlow < 0.00000000000001))) {
    outReal[((_eOutIdx * outStride) | 0)] = (_eFast - _eSlow) / _eSlow * 100.0;
  } else {
    outReal[((_eOutIdx * outStride) | 0)] = 0.0;
  }
  _eOutIdx += 1;
  _eToday = _eSlowStart + 1;
  while (_eToday <= endIdx) {
    _eX = inVolume[_eToday++];
    {
      const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * _eX;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _eFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * _eX;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _eSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    if (!((-0.00000000000001 < _eSlow) && (_eSlow < 0.00000000000001))) {
      outReal[((_eOutIdx * outStride) | 0)] = (_eFast - _eSlow) / _eSlow * 100.0;
    } else {
      outReal[((_eOutIdx * outStride) | 0)] = 0.0;
    }
    _eOutIdx += 1;
  }
  outBegIdx.value = _eSlowStart;
  outNBElement.value = _eOutIdx;
  sp.optInFastPeriod = optInFastPeriod;
  sp.optInSlowPeriod = optInSlowPeriod;
  sp.optInMAType = optInMAType;
  sp._eFastK = _eFastK;
  sp._eSlowK = _eSlowK;
  sp._eFast = _eFast;
  sp._eSlow = _eSlow;
  sp._eFastBeta = _eFastBeta;
  sp._eSlowBeta = _eSlowBeta;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}
