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
import { PARAM_RANGES, apoLookbackPositional, apoOptionsOf } from '../shared/apo.ts';
import type { ApoOptions, ApoResult } from '../shared/apo.ts';
import type { apo } from '../batch/apo.ts';

/**** Streaming API *****/

/**
 * A live APO stream: one value per closed bar, bit-identical to {@link apo} over
 * the same series. Open it with {@link apoOpen} or {@link apoOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/apo](https://ta-lib.org/functions/apo).
 */
export class ApoStream {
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
  sub0!: MaStream;
  /** @internal */
  sub1!: MaStream;
  // Non-null where the fast path applies: the `sub` handles are then unset.
  /** @internal */
  arm: ApoArmStream | null = null;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): ApoStream {
    return new ApoStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link apo} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('APO advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source data series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('APO update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('APO update', 'real');
    }
    const arm = this.arm;
    if (arm === null) {
      apoStepImpl(this, real);
    } else {
      apoArmStepImpl(arm, real);
      this.cur_outReal = arm.cur_outReal;
    }
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source data series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('APO peek', 'real');
    }
    const sp = this;
    const inReal = real;
    const arm = sp.arm;
    if (arm !== null) {
      return arm.peek(inReal);
    }
    let cur_tempBuffer = 0;
    let cur_outReal = 0;
    cur_tempBuffer = sp.sub0.peek(inReal);
    cur_outReal = sp.sub1.peek(inReal);
    cur_outReal = cur_tempBuffer - cur_outReal;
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
  clone(): ApoStream {
    const c = new ApoStream(this.core);
    c.optInFastPeriod = this.optInFastPeriod;
    c.optInSlowPeriod = this.optInSlowPeriod;
    c.optInMAType = this.optInMAType;
    c.cur_outReal = this.cur_outReal;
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

function apoStepImpl(sp: ApoStream, inReal: number): void {
  let cur_tempBuffer = 0;
  let cur_outReal = 0;
  cur_tempBuffer = sp.sub0.update(inReal);
  cur_outReal = sp.sub1.update(inReal);
  cur_outReal = cur_tempBuffer - cur_outReal;
  sp.cur_outReal = cur_outReal;
}

function apoOpenImpl(
  sp: ApoStream,
  inReal: Float64Array,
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
  let tempInteger = 0;
  const fastBeg = new MInteger();
  const fastNb = new MInteger();
  let offset = 0;
  let i = 0;
  const historyLen = inReal.length;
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
  if (historyLen < apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInMAType === MAType.EMA) {
    const arm = ApoArmStream.of(core);
    const armCode = apoArmOpenImpl(arm, inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, outReal, outStride);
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
   * than apo's own — so it reads the whole range and computes a result the
   * empty slow MA then discards. Observably identical (the slow MA's own early
   * return already yields 0,0 here), but it is the difference between "a range
   * that ends before the lookback reads nothing" being true of this function and
   * being false: with a caller-supplied inReal that stops short of endIdx, that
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
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInFastPeriod, (optInMAType as MAType), fastBeg, fastNb, tempBuffer);
  /* Calculate the slow MA into the output. */
  const sub1 = maOpenAndFillInternal(core, inReal, startIdx, optInSlowPeriod, (optInMAType as MAType), outBegIdx, outNBElement, sc_outReal);
  /* fastNb - *outNBElement == slowBeg - fastBeg (the fast MA has at least as
   * many outputs), so tempBuffer[i+offset] is the fast MA at the same bar as
   * outReal[i], with a non-negative index. An empty slow MA skips the loop.
   */
  offset = fastNb.value - outNBElement.value;
  /* Calculate (fast MA)-(slow MA) in the output. */
  for (i = 0; i < outNBElement.value; i += 1) {
    sc_outReal[i] = tempBuffer[i + offset] - sc_outReal[i];
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInFastPeriod = optInFastPeriod;
  sp.optInSlowPeriod = optInSlowPeriod;
  sp.optInMAType = optInMAType;
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function apoOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ApoStream {
  const sp = ApoStream.of(core);
  const retCode = apoOpenImpl(sp, inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('APO openAndFill', inReal.length, startIdx, apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('APO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  throw streamFailure('APO openAndFill', retCode);
}

/** @internal */
export function apoOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
): ApoStream {
  const sp = ApoStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = apoOpenImpl(sp, inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('APO open', inReal.length, startIdx, apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('APO open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  throw streamFailure('APO open', retCode);
}

/** @internal */
export function apoOpenPositional(
  inReal: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): ApoStream {
  optInFastPeriod = requireInt32('APO open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('APO open', 'slowPeriod', optInSlowPeriod);
  optInMAType = requireInt32('APO open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('APO open', 'real', inReal);
  requireHistory('APO open', 'real', inReal.length);
  return apoOpenInternal(core, float64(inReal), 0, optInFastPeriod, optInSlowPeriod, optInMAType);
}

/** @internal */
export function apoOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ApoStream {
  optInFastPeriod = requireInt32('APO openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('APO openAndFill', 'slowPeriod', optInSlowPeriod);
  optInMAType = requireInt32('APO openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('APO openAndFill', 'real', inReal);
  requireHistory('APO openAndFill', 'real', inReal.length);
  const guardLookback = apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('APO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  const guardOutLen = openFillCount('APO openAndFill', inReal.length, guardLookback);
  requireOutput('APO openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('APO openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('APO openAndFill', 'outReal', 'real');
  }
  return apoOpenAndFillInternal(core, inRealF64, 0, optInFastPeriod, optInSlowPeriod, optInMAType, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live APO stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link apo} there.
 *
 * @param real - Warm-up history. Source data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ApoOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `apoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { MAType, apoOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = apoOpen(series, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   maType: MAType.EMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function apoOpen(real: ArrayLike<number>, options?: ApoOptions): ApoStream {
  const o = apoOptionsOf('APO open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('APO open', o.core);
  return apoOpenPositional(real, optInFastPeriod, optInSlowPeriod, optInMAType, core);
}

/**
 * {@link apoOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link apo}.
 *
 * @param real - Warm-up history. Source data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ApoOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link apo} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `apoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, apoOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = apoOpenAndFill(series, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   maType: MAType.EMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function apoOpenAndFill(real: ArrayLike<number>, options?: ApoOptions): ApoResult & { stream: ApoStream } {
  const o = apoOptionsOf('APO openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('APO openAndFill', o.core);
  const capacity = fillCapacity(apoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = apoOpenAndFillPositional(real, optInFastPeriod, optInSlowPeriod, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

class ApoArmStream {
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
  static of(core: Core): ApoArmStream {
    return new ApoArmStream(core);
  }

  peek(real: number): number {
    const sp = this;
    const inReal = real;
    let _eX = 0;
    let _eFast = sp._eFast;
    let _eSlow = sp._eSlow;
    let cur_outReal = 0;
    _eX = inReal;
    _eFast = fma(sp._eFastBeta, _eFast, sp._eFastK * _eX);
    _eSlow = fma(sp._eSlowBeta, _eSlow, sp._eSlowK * _eX);
    cur_outReal = _eFast - _eSlow;
    return cur_outReal;
  }

  clone(): ApoArmStream {
    const c = new ApoArmStream(this.core);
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

function apoArmStepImpl(sp: ApoArmStream, inReal: number): void {
  let _eX = 0;
  _eX = inReal;
  sp._eFast = fma(sp._eFastBeta, sp._eFast, sp._eFastK * _eX);
  sp._eSlow = fma(sp._eSlowBeta, sp._eSlow, sp._eSlowK * _eX);
  sp.cur_outReal = sp._eFast - sp._eSlow;
}

function apoArmOpenImpl(
  sp: ApoArmStream,
  inReal: Float64Array,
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
  const historyLen = inReal.length;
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
   * than apo's own — so it reads the whole range and computes a result the
   * empty slow MA then discards. Observably identical (the slow MA's own early
   * return already yields 0,0 here), but it is the difference between "a range
   * that ends before the lookback reads nothing" being true of this function and
   * being false: with a caller-supplied inReal that stops short of endIdx, that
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
  /* The first-bar seed: both EMA start on inReal[0], as each does in
   * the general path.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    _eFast = inReal[0];
    _eSlow = inReal[0];
    _eToday = 1;
    while (_eToday <= _eSlowStart) {
      _eX = inReal[_eToday++];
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
      _eFast += inReal[_eFastToday++];
    }
    _eFast = _eFast / optInFastPeriod;
    while (_eFastToday <= _eSlowStart) {
      {
        const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * inReal[_eFastToday++];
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
      _eSlow += inReal[_eSlowToday++];
    }
    _eSlow = _eSlow / optInSlowPeriod;
    while (_eSlowToday <= _eSlowStart) {
      {
        const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * inReal[_eSlowToday++];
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
  outReal[((_eOutIdx * outStride) | 0)] = _eFast - _eSlow;
  _eOutIdx += 1;
  _eToday = _eSlowStart + 1;
  while (_eToday <= endIdx) {
    _eX = inReal[_eToday++];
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
    outReal[((_eOutIdx * outStride) | 0)] = _eFast - _eSlow;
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
