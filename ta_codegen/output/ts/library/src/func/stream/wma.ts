// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, wmaLookbackPositional, wmaOptionsOf } from '../shared/wma.ts';
import type { WmaOptions, WmaResult } from '../shared/wma.ts';
import type { wma } from '../batch/wma.ts';

/**** Streaming API *****/

/* Using wma_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live WMA stream: one value per closed bar, bit-identical to {@link wma} over
 * the same series. Open it with {@link wmaOpen} or {@link wmaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/wma](https://ta-lib.org/functions/wma).
 */
export class WmaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  barsUntilAnchor: number = 0;
  /** @internal */
  trailingValue: number = 0;
  /** @internal */
  periodSum: number = 0;
  /** @internal */
  periodSub: number = 0;
  /** @internal */
  divider: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  winPos_j: number = 0;
  /** @internal */
  winCap_j: number = 1;
  /** @internal */
  win_j_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: 0 where a
  // period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): WmaStream {
    return new WmaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link wma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('WMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/data series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeCount >= this.nextEvent) {
      return +wmaUpdateEvent(this, real);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('WMA update', 'real');
    }
    wmaFastStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/data series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('WMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let j = 0;
    let tempReal = 0;
    let weight = 0;
    let windowSum = 0;
    let barsUntilAnchor = sp.barsUntilAnchor;
    let cur_outReal = 0;
    let periodSub = sp.periodSub;
    let periodSum = sp.periodSum;
    let trailingValue = sp.trailingValue;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    pkSlot0 = sp.winPos_j;
    pkVal0 = inReal;
    barsUntilAnchor -= 1;
    if (barsUntilAnchor <= 0) {
      /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
       * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
       */
      windowSum = 0.0;
      weight = 1.0;
      for (j = sp.lookbackTotal; j >= 0; j -= 1) {
        pkIdx0 = (sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j;
        tempReal = (pkIdx0 !== pkSlot0) ? sp.win_j_inReal[pkIdx0] : pkVal0;
        windowSum += tempReal * weight;
        weight += 1;
      }
    } else {
      tempReal = inReal;
      /* Step the total itself and divide a copy: a C# stream reloads a total
       * it divides after this branch, and a stepped copy lengthens the open
       * loop's chain.
       */
      periodSum -= periodSub - tempReal * sp.optInTimePeriod;
      windowSum = periodSum;
      periodSub += tempReal - trailingValue;
    }
    /* Read before the store below: at outReal == inReal it can be the same slot. */
    cur_outReal = windowSum / sp.divider;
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
  clone(): WmaStream {
    const c = new WmaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.barsUntilAnchor = this.barsUntilAnchor;
    c.trailingValue = this.trailingValue;
    c.periodSum = this.periodSum;
    c.periodSub = this.periodSub;
    c.divider = this.divider;
    c.lookbackTotal = this.lookbackTotal;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inReal = this.ring_trailingIdx_inReal.slice();
    c.winPos_j = this.winPos_j;
    c.winCap_j = this.winCap_j;
    c.win_j_inReal = this.win_j_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function wmaUpdateEvent(sp: WmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('WMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('WMA update', 'real');
  }
  wmaStepImpl(sp, real);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

function wmaFastStepImpl(sp: WmaStream, inReal: number): void {
  let j = 0;
  let tempReal = 0;
  let weight = 0;
  let windowSub = 0;
  let windowSum = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  sp.win_j_inReal[sp.winPos_j] = inReal;
  sp.barsUntilAnchor -= 1;
  if (sp.barsUntilAnchor <= 0) {
    sp.barsUntilAnchor = ((6 * sp.optInTimePeriod) | 0);
    /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
     * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
     */
    windowSub = 0.0;
    windowSum = 0.0;
    weight = 1.0;
    for (j = sp.lookbackTotal; j >= 0; j -= 1) {
      tempReal = sp.win_j_inReal[(sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j];
      windowSub += tempReal;
      windowSum += tempReal * weight;
      weight += 1;
    }
    sp.periodSub = windowSub;
    sp.periodSum = windowSum;
  } else {
    tempReal = inReal;
    /* Step the total itself and divide a copy: a C# stream reloads a total
     * it divides after this branch, and a stepped copy lengthens the open
     * loop's chain.
     */
    sp.periodSum -= sp.periodSub - tempReal * sp.optInTimePeriod;
    windowSum = sp.periodSum;
    sp.periodSub += tempReal - sp.trailingValue;
  }
  /* Read before the store below: at outReal == inReal it can be the same slot. */
  sp.trailingValue = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
  sp.cur_outReal = windowSum / sp.divider;
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
  sp.winPos_j = sp.winPos_j + 1;
  if (sp.winPos_j >= sp.winCap_j) {
    sp.winPos_j = 0;
  }
}

function wmaStepImpl(sp: WmaStream, inReal: number): void {
  let j = 0;
  let tempReal = 0;
  let weight = 0;
  let windowSub = 0;
  let windowSum = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  sp.win_j_inReal[sp.winPos_j] = inReal;
  sp.barsUntilAnchor -= 1;
  if (sp.barsUntilAnchor <= 0) {
    sp.barsUntilAnchor = ((6 * sp.optInTimePeriod) | 0);
    /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
     * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
     */
    windowSub = 0.0;
    windowSum = 0.0;
    weight = 1.0;
    for (j = sp.lookbackTotal; j >= 0; j -= 1) {
      tempReal = sp.win_j_inReal[(sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j];
      windowSub += tempReal;
      windowSum += tempReal * weight;
      weight += 1;
    }
    sp.periodSub = windowSub;
    sp.periodSum = windowSum;
  } else {
    tempReal = inReal;
    /* Step the total itself and divide a copy: a C# stream reloads a total
     * it divides after this branch, and a stepped copy lengthens the open
     * loop's chain.
     */
    sp.periodSum -= sp.periodSub - tempReal * sp.optInTimePeriod;
    windowSum = sp.periodSum;
    sp.periodSub += tempReal - sp.trailingValue;
  }
  /* Read before the store below: at outReal == inReal it can be the same slot. */
  sp.trailingValue = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
  sp.cur_outReal = windowSum / sp.divider;
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
  sp.winPos_j = sp.winPos_j + 1;
  if (sp.winPos_j >= sp.winCap_j) {
    sp.winPos_j = 0;
  }
}

function wmaOpenImpl(
  sp: WmaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let inIdx = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let j = 0;
  let barsUntilAnchor = 0;
  let trailingValue = 0;
  let periodSum = 0;
  let periodSub = 0;
  let tempReal = 0;
  let weight = 0;
  let divider = 0;
  let windowSub = 0;
  let windowSum = 0;
  let lookbackTotal = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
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
    let fillLb = wmaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.barsUntilAnchor = 0;
    sp.trailingValue = 0;
    sp.periodSum = 0;
    sp.periodSub = 0;
    sp.divider = 0;
    sp.lookbackTotal = 0;
    sp.ringPos_trailingIdx = 0;
    sp.ringCap_trailingIdx = 0;
    sp.ring_trailingIdx_inReal = new Float64Array(1);
    sp.winPos_j = 0;
    sp.winCap_j = 1;
    sp.win_j_inReal = new Float64Array(1);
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
  /* Keep periodSub and trailingValue apart in this list: it orders the C
   * handle, and side by side gcc loads the two as one 16-byte value the last
   * bar stored as two, which stalls every Update.
   */
  lookbackTotal = optInTimePeriod - 1;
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
  /* Weighted denominator 1+2+...+n = n(n+1)/2. Computed in double: the
   * int product n*(n+1) overflows int32 at n>=46341 (#142).
   */
  divider = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
  outIdx = 0;
  trailingIdx = startIdx - lookbackTotal;
  inIdx = startIdx;
  trailingValue = 0.0;
  periodSub = trailingValue;
  periodSum = periodSub;
  /* The first bar counts as due: the window scan below also primes the totals. */
  barsUntilAnchor = 1;
  while (inIdx <= endIdx) {
    barsUntilAnchor -= 1;
    if (barsUntilAnchor <= 0) {
      barsUntilAnchor = ((6 * optInTimePeriod) | 0);
      /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
       * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
       */
      windowSub = 0.0;
      windowSum = 0.0;
      weight = 1.0;
      for (j = inIdx - lookbackTotal; j <= inIdx; j += 1) {
        tempReal = inReal[j];
        windowSub += tempReal;
        windowSum += tempReal * weight;
        weight += 1;
      }
      periodSub = windowSub;
      periodSum = windowSum;
    } else {
      tempReal = inReal[inIdx];
      /* Step the total itself and divide a copy: a C# stream reloads a total
       * it divides after this branch, and a stepped copy lengthens the open
       * loop's chain.
       */
      periodSum -= periodSub - tempReal * optInTimePeriod;
      windowSum = periodSum;
      periodSub += tempReal - trailingValue;
    }
    /* Read before the store below: at outReal == inReal it can be the same slot. */
    trailingValue = inReal[trailingIdx];
    trailingIdx += 1;
    outReal[((outIdx++ * outStride) | 0)] = windowSum / divider;
    inIdx += 1;
  }
  /* Set output limits. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingIdx = inIdx - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  const cap_j = lookbackTotal + 1;
  if (cap_j < 1 || cap_j > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_j_inReal = inReal.slice(historyLen - cap_j, historyLen);
  sp.optInTimePeriod = optInTimePeriod;
  sp.barsUntilAnchor = barsUntilAnchor;
  sp.trailingValue = trailingValue;
  sp.periodSum = periodSum;
  sp.periodSub = periodSub;
  sp.divider = divider;
  sp.lookbackTotal = lookbackTotal;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.winPos_j = 0;
  sp.winCap_j = cap_j;
  sp.win_j_inReal = capWin_j_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function wmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): WmaStream {
  const sp = WmaStream.of(core);
  const retCode = wmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('WMA openAndFill', inReal.length, startIdx, wmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && wmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('WMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('WMA openAndFill', retCode);
}

/** @internal */
export function wmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): WmaStream {
  const sp = WmaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = wmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('WMA open', inReal.length, startIdx, wmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && wmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('WMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('WMA open', retCode);
}

/** @internal */
export function wmaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): WmaStream {
  optInTimePeriod = requireInt32('WMA open', 'timePeriod', optInTimePeriod);
  requireArgument('WMA open', 'real', inReal);
  requireHistory('WMA open', 'real', inReal.length);
  return wmaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function wmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): WmaStream {
  optInTimePeriod = requireInt32('WMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('WMA openAndFill', 'real', inReal);
  requireHistory('WMA openAndFill', 'real', inReal.length);
  const guardLookback = wmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('WMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('WMA openAndFill', inReal.length, guardLookback);
  requireOutput('WMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('WMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('WMA openAndFill', 'outReal', 'real');
  }
  return wmaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live WMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link wma} there.
 *
 * @param real - Warm-up history. Source price/data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link WmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `wmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { wmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = wmaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function wmaOpen(real: ArrayLike<number>, options?: WmaOptions): WmaStream {
  const o = wmaOptionsOf('WMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('WMA open', o.core);
  return wmaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link wmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link wma}.
 *
 * @param real - Warm-up history. Source price/data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link WmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link wma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `wmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { wmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = wmaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function wmaOpenAndFill(real: ArrayLike<number>, options?: WmaOptions): WmaResult & { stream: WmaStream } {
  const o = wmaOptionsOf('WMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('WMA openAndFill', o.core);
  const capacity = fillCapacity(wmaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = wmaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function wmaStepTape(sp: WmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let j = 0;
  let tempReal = 0;
  let weight = 0;
  let windowSub = 0;
  let windowSum = 0;
  sp.barsUntilAnchor -= 1;
  if (sp.barsUntilAnchor <= 0) {
    sp.barsUntilAnchor = ((6 * sp.optInTimePeriod) | 0);
    /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
     * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
     */
    windowSub = 0.0;
    windowSum = 0.0;
    weight = 1.0;
    for (j = sp.lookbackTotal; j >= 0; j -= 1) {
      tempReal = tape[(tapeBase - j) & tapeMask];
      windowSub += tempReal;
      windowSum += tempReal * weight;
      weight += 1;
    }
    sp.periodSub = windowSub;
    sp.periodSum = windowSum;
  } else {
    tempReal = inReal;
    /* Step the total itself and divide a copy: a C# stream reloads a total
     * it divides after this branch, and a stepped copy lengthens the open
     * loop's chain.
     */
    sp.periodSum -= sp.periodSub - tempReal * sp.optInTimePeriod;
    windowSum = sp.periodSum;
    sp.periodSub += tempReal - sp.trailingValue;
  }
  /* Read before the store below: at outReal == inReal it can be the same slot. */
  sp.trailingValue = tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
  sp.cur_outReal = windowSum / sp.divider;
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function wmaPeekTape(sp: WmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let j = 0;
  let tempReal = 0;
  let weight = 0;
  let windowSum = 0;
  let barsUntilAnchor = sp.barsUntilAnchor;
  let cur_outReal = 0;
  let periodSub = sp.periodSub;
  let periodSum = sp.periodSum;
  let trailingValue = sp.trailingValue;
  let pkSlot0 = -1;
  let pkVal0 = 0;
  pkSlot0 = tapeBase & tapeMask;
  pkVal0 = inReal;
  barsUntilAnchor -= 1;
  if (barsUntilAnchor <= 0) {
    /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
     * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
     */
    windowSum = 0.0;
    weight = 1.0;
    for (j = sp.lookbackTotal; j >= 0; j -= 1) {
      tempReal = (((tapeBase - j) & tapeMask) !== pkSlot0) ? tape[(tapeBase - j) & tapeMask] : pkVal0;
      windowSum += tempReal * weight;
      weight += 1;
    }
  } else {
    tempReal = inReal;
    /* Step the total itself and divide a copy: a C# stream reloads a total
     * it divides after this branch, and a stepped copy lengthens the open
     * loop's chain.
     */
    periodSum -= periodSub - tempReal * sp.optInTimePeriod;
    windowSum = periodSum;
    periodSub += tempReal - trailingValue;
  }
  /* Read before the store below: at outReal == inReal it can be the same slot. */
  cur_outReal = windowSum / sp.divider;
  return cur_outReal;
}

/** @internal */
export function wmaTapeDetach(sp: WmaStream): number {
  let reach = 0;
  sp.ring_trailingIdx_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdx > reach) {
    reach = sp.ringCap_trailingIdx;
  }
  sp.win_j_inReal = new Float64Array(0);
  if (sp.winCap_j - 1 > reach) {
    reach = sp.winCap_j - 1;
  }
  return reach;
}
