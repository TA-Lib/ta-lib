// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, ceLookbackPositional, ceOptionsOf } from '../shared/ce.ts';
import type { CeOptions, CeResult } from '../shared/ce.ts';
import type { ce } from '../batch/ce.ts';

/**** Streaming API *****/

/**
 * A live CE stream: one value per closed bar, bit-identical to {@link ce} over the
 * same series. Open it with {@link ceOpen} or {@link ceOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ce](https://ta-lib.org/functions/ce).
 */
export class CeStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInMultiplier: number = 0;
  /** @internal */
  lastP: number = 0;
  /** @internal */
  prevATR: number = 0;
  /** @internal */
  wAlpha: number = 0;
  /** @internal */
  wBeta: number = 0;
  /** @internal */
  hhPre: number = 0;
  /** @internal */
  llPre: number = 0;
  /** @internal */
  hhBuf_Idx: number = 0;
  /** @internal */
  maxIdx_hhBuf: number = 0;
  /** @internal */
  llBuf_Idx: number = 0;
  /** @internal */
  maxIdx_llBuf: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  cb_hhBuf: Float64Array = new Float64Array(1);
  /** @internal */
  cb_llBuf: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outRealLong: number = 0;
  /** @internal */
  cur_outRealShort: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): CeStream {
    return new CeStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ce} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CE advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link CeOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: CeOut): CeOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('CE update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('CE update', 'CeOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CE update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    ceStepImpl(this, high, low, close);
    this.outRangeCount++;
    if (out === undefined) {
      out = new CeOut();
    }
    out.outLong = this.cur_outRealLong;
    out.outShort = this.cur_outRealShort;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link CeOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: CeOut): CeOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('CE peek', 'CeOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CE peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let val2 = 0;
    let val3 = 0;
    let greatest = 0;
    let tempCY = 0;
    let tempLT = 0;
    let tempHT = 0;
    let tempReal = 0;
    let highest = 0;
    let lowest = 0;
    let band = 0;
    let cur_outRealLong = 0;
    let cur_outRealShort = 0;
    let hhBuf_Idx = sp.hhBuf_Idx;
    let hhPre = sp.hhPre;
    let llPre = sp.llPre;
    let prevATR = sp.prevATR;
    tempLT = inLow;
    tempHT = inHigh;
    tempCY = sp.lag1_inClose;
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(sp.wBeta, prevATR, sp.wAlpha * greatest);
    /* Keep this shape: the prefix extreme selected in a local, the
     * block-start override after it, one store. A store made only when the
     * bar sets a new extreme, or the override ahead of the select, compiles
     * to a data-dependent branch in the stream step, where the prefix lives
     * in the handle.
     */
    highest = hhPre;
    lowest = llPre;
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    if (hhBuf_Idx === 0) {
      highest = tempHT;
      lowest = tempLT;
    }
    if (hhBuf_Idx < sp.lastP) {
      tempReal = sp.cb_hhBuf[hhBuf_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = sp.cb_llBuf[hhBuf_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    band = sp.optInMultiplier * prevATR;
    cur_outRealLong = highest - band;
    cur_outRealShort = lowest + band;
    if (out === undefined) {
      out = new CeOut();
    }
    out.outLong = cur_outRealLong;
    out.outShort = cur_outRealShort;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link CeOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: CeOut): CeOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('CE value', 'CeOut');
    }
    if (out === undefined) {
      out = new CeOut();
    }
    out.outLong = this.cur_outRealLong;
    out.outShort = this.cur_outRealShort;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): CeStream {
    const c = new CeStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInMultiplier = this.optInMultiplier;
    c.lastP = this.lastP;
    c.prevATR = this.prevATR;
    c.wAlpha = this.wAlpha;
    c.wBeta = this.wBeta;
    c.hhPre = this.hhPre;
    c.llPre = this.llPre;
    c.hhBuf_Idx = this.hhBuf_Idx;
    c.maxIdx_hhBuf = this.maxIdx_hhBuf;
    c.llBuf_Idx = this.llBuf_Idx;
    c.maxIdx_llBuf = this.maxIdx_llBuf;
    c.lag1_inClose = this.lag1_inClose;
    c.cb_hhBuf = this.cb_hhBuf.slice();
    c.cb_llBuf = this.cb_llBuf.slice();
    c.cur_outRealLong = this.cur_outRealLong;
    c.cur_outRealShort = this.cur_outRealShort;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one CE bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class CeOut {
  /**
   * Highest high less the multiple of the Average True Range; the stop for a long
   * position.
   */
  outLong: number = NaN;
  /**
   * Lowest low plus the multiple of the Average True Range; the stop for a short
   * position.
   */
  outShort: number = NaN;
}

function ceStepImpl(sp: CeStream, inHigh: number, inLow: number, inClose: number): void {
  let ip = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  let tempReal = 0;
  let sufHi = 0;
  let sufLo = 0;
  let highest = 0;
  let lowest = 0;
  let band = 0;
  tempLT = inLow;
  tempHT = inHigh;
  tempCY = sp.lag1_inClose;
  greatest = tempHT - tempLT;
  /* val1 */
  val2 = Math.abs(tempCY - tempHT);
  if (val2 > greatest) {
    greatest = val2;
  }
  val3 = Math.abs(tempCY - tempLT);
  if (val3 > greatest) {
    greatest = val3;
  }
  sp.prevATR = fma(sp.wBeta, sp.prevATR, sp.wAlpha * greatest);
  /* Keep this shape: the prefix extreme selected in a local, the
   * block-start override after it, one store. A store made only when the
   * bar sets a new extreme, or the override ahead of the select, compiles
   * to a data-dependent branch in the stream step, where the prefix lives
   * in the handle.
   */
  highest = sp.hhPre;
  lowest = sp.llPre;
  if (tempHT > highest) {
    highest = tempHT;
  }
  if (tempLT < lowest) {
    lowest = tempLT;
  }
  if (sp.hhBuf_Idx === 0) {
    highest = tempHT;
    lowest = tempLT;
  }
  sp.hhPre = highest;
  sp.llPre = lowest;
  if (sp.hhBuf_Idx < sp.lastP) {
    tempReal = sp.cb_hhBuf[sp.hhBuf_Idx + 1];
    if (tempReal > highest) {
      highest = tempReal;
    }
    tempReal = sp.cb_llBuf[sp.hhBuf_Idx + 1];
    if (tempReal < lowest) {
      lowest = tempReal;
    }
  }
  sp.cb_hhBuf[sp.hhBuf_Idx] = tempHT;
  sp.cb_llBuf[sp.hhBuf_Idx] = tempLT;
  sp.hhBuf_Idx = sp.hhBuf_Idx + 1;
  if (sp.hhBuf_Idx > sp.maxIdx_hhBuf) {
    sp.hhBuf_Idx = 0;
  }
  band = sp.optInMultiplier * sp.prevATR;
  sp.cur_outRealLong = highest - band;
  sp.cur_outRealShort = lowest + band;
  /* A completed block becomes its suffix extrema. Nothing this bar reads
   * them, so the pass stays below the output stores, where the peek
   * frame never runs it.
   */
  if (sp.hhBuf_Idx === 0) {
    sufHi = sp.cb_hhBuf[sp.lastP];
    sufLo = sp.cb_llBuf[sp.lastP];
    ip = sp.lastP;
    while (ip > 1) {
      ip -= 1;
      tempReal = sp.cb_hhBuf[ip];
      if (tempReal > sufHi) {
        sufHi = tempReal;
      }
      sp.cb_hhBuf[ip] = sufHi;
      tempReal = sp.cb_llBuf[ip];
      if (tempReal < sufLo) {
        sufLo = tempReal;
      }
      sp.cb_llBuf[ip] = sufLo;
    }
  }
  sp.lag1_inClose = inClose;
}

function ceOpenImpl(
  sp: CeStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMultiplier: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealLong: Float64Array,
  outRealShort: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let hhBuf!: Float64Array;
  let hhBuf_Idx = 0;
  let maxIdx_hhBuf = 0;
  let llBuf!: Float64Array;
  let llBuf_Idx = 0;
  let maxIdx_llBuf = 0;
  let i = 0;
  let ip = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let lastP = 0;
  let prevATR = 0;
  let periodTotal = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  let tempReal = 0;
  let hhPre = 0;
  let llPre = 0;
  let sufHi = 0;
  let sufLo = 0;
  let highest = 0;
  let lowest = 0;
  let band = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 22;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMultiplier === Core.REAL_DEFAULT) {
    optInMultiplier = 3.0;
  } else if (!(optInMultiplier >= 0e0 && optInMultiplier <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = ceLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Two rolling extrema, van Herk / Gil-Werman, one buffer each: the window
   * ending in slot j is the current block's prefix extremum joined with the
   * previous block's suffix extremum from slot j+1. A slot holds the raw value
   * while its block is filling and is turned into the suffix extremum, in
   * place, when the block completes; slot j+1 is always still the previous
   * block's when slot j is filled. The high and low sides share an index.
   *
   * The extrema are exact, so both outputs must stay bit-identical to
   * TA_MAX(high) - x*TA_ATR and its mirror, whatever the block phase; only
   * the sign of a zero tied between +0.0 and -0.0 is free.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  hhBuf = new Float64Array(optInTimePeriod);
  maxIdx_hhBuf = optInTimePeriod - 1;
  hhBuf_Idx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  llBuf = new Float64Array(optInTimePeriod);
  maxIdx_llBuf = optInTimePeriod - 1;
  llBuf_Idx = 0;
  lastP = optInTimePeriod - 1;
  /* The Average True Range is carried inline rather than taken from a call,
   * so that the extreme window and the average advance together one bar at
   * a time and the body streams.
   *
   * The arithmetic order below is the bit-exactness contract with TA_ATR (do
   * not reorder): True Range from high-low, then the two previous-close
   * distances in that order; the seed summed from 0.0 over the first 'period'
   * True Ranges and divided once; the same two Wilder coefficients, wBeta
   * rounded and wAlpha derived from it, in one fused statement.
   */
  wBeta = (optInTimePeriod - 1) / optInTimePeriod;
  wAlpha = 1.0 - wBeta;
  today = startIdx - lookbackTotal + 1;
  periodTotal = 0.0;
  i = optInTimePeriod;
  while (i-- > 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    periodTotal += greatest;
    today += 1;
  }
  prevATR = periodTotal / optInTimePeriod;
  /* Skip the bars the lookback adds for the unstable period. Taking the count
   * from the lookback rather than naming the setting keeps the two from
   * disagreeing.
   */
  i = lookbackTotal - optInTimePeriod;
  while (i !== 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(wBeta, prevATR, wAlpha * greatest);
    today += 1;
    i -= 1;
  }
  /* prevATR is now the Average True Range of bar today-1, the first output
   * bar. Its extreme window is one whole block, taken straight from the
   * input.
   */
  highest = inHigh[today - 1];
  lowest = inLow[today - 1];
  hhBuf[lastP] = highest;
  llBuf[lastP] = lowest;
  ip = lastP;
  while (ip > 0) {
    ip -= 1;
    tempHT = inHigh[today - 1 - lastP + ip];
    tempLT = inLow[today - 1 - lastP + ip];
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    hhBuf[ip] = highest;
    llBuf[ip] = lowest;
  }
  hhPre = highest;
  llPre = lowest;
  /* The multiple of the ATR is formed on its own, never fused into the
   * offset, so that each line is TA_MAX - x*TA_ATR (or its mirror) as a
   * caller composing the three functions would compute it.
   */
  band = optInMultiplier * prevATR;
  outRealLong[((0 * outStride) | 0)] = highest - band;
  outRealShort[((0 * outStride) | 0)] = lowest + band;
  outIdx = 1;
  while (today <= endIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(wBeta, prevATR, wAlpha * greatest);
    /* Keep this shape: the prefix extreme selected in a local, the
     * block-start override after it, one store. A store made only when the
     * bar sets a new extreme, or the override ahead of the select, compiles
     * to a data-dependent branch in the stream step, where the prefix lives
     * in the handle.
     */
    highest = hhPre;
    lowest = llPre;
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    if (hhBuf_Idx === 0) {
      highest = tempHT;
      lowest = tempLT;
    }
    hhPre = highest;
    llPre = lowest;
    if (hhBuf_Idx < lastP) {
      tempReal = hhBuf[hhBuf_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = llBuf[hhBuf_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    hhBuf[hhBuf_Idx] = tempHT;
    llBuf[hhBuf_Idx] = tempLT;
    hhBuf_Idx++;
    if (hhBuf_Idx > maxIdx_hhBuf) {
      hhBuf_Idx = 0;
    }
    band = optInMultiplier * prevATR;
    outRealLong[((outIdx * outStride) | 0)] = highest - band;
    outRealShort[((outIdx * outStride) | 0)] = lowest + band;
    /* A completed block becomes its suffix extrema. Nothing this bar reads
     * them, so the pass stays below the output stores, where the peek
     * frame never runs it.
     */
    if (hhBuf_Idx === 0) {
      sufHi = hhBuf[lastP];
      sufLo = llBuf[lastP];
      ip = lastP;
      while (ip > 1) {
        ip -= 1;
        tempReal = hhBuf[ip];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        hhBuf[ip] = sufHi;
        tempReal = llBuf[ip];
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        llBuf[ip] = sufLo;
      }
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capCb_hhBuf = maxIdx_hhBuf + 1;
  if (capCb_hhBuf > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_llBuf = maxIdx_llBuf + 1;
  if (capCb_llBuf > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInMultiplier = optInMultiplier;
  sp.lastP = lastP;
  sp.prevATR = prevATR;
  sp.wAlpha = wAlpha;
  sp.wBeta = wBeta;
  sp.hhPre = hhPre;
  sp.llPre = llPre;
  sp.hhBuf_Idx = hhBuf_Idx;
  sp.maxIdx_hhBuf = maxIdx_hhBuf;
  sp.llBuf_Idx = llBuf_Idx;
  sp.maxIdx_llBuf = maxIdx_llBuf;
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.cb_hhBuf = hhBuf;
  sp.cb_llBuf = llBuf;
  sp.cur_outRealLong = outRealLong[(outNBElement.value - 1) * outStride];
  sp.cur_outRealShort = outRealShort[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function ceOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMultiplier: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealLong: Float64Array,
  outRealShort: Float64Array,
): CeStream {
  const sp = CeStream.of(core);
  const retCode = ceOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInMultiplier, outBegIdx, outNBElement, outRealLong, outRealShort, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CE openAndFill', inHigh.length, startIdx, ceLookbackPositional(optInTimePeriod, optInMultiplier, core));
  }
  if (retCode === RetCode.BAD_PARAM && ceLookbackPositional(optInTimePeriod, optInMultiplier, core) < 0) {
    throw rejectedParams('CE openAndFill', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  throw streamFailure('CE openAndFill', retCode);
}

/** @internal */
export function ceOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMultiplier: number,
): CeStream {
  const sp = CeStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealLong = new Float64Array(1);
  const sink_outRealShort = new Float64Array(1);
  const retCode = ceOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInMultiplier, outBegIdx, outNBElement, sink_outRealLong, sink_outRealShort, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CE open', inHigh.length, startIdx, ceLookbackPositional(optInTimePeriod, optInMultiplier, core));
  }
  if (retCode === RetCode.BAD_PARAM && ceLookbackPositional(optInTimePeriod, optInMultiplier, core) < 0) {
    throw rejectedParams('CE open', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  throw streamFailure('CE open', retCode);
}

/** @internal */
export function ceOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInMultiplier: number,
  core: Core = Core.DEFAULT,
): CeStream {
  optInTimePeriod = requireInt32('CE open', 'timePeriod', optInTimePeriod);
  optInMultiplier = requireReal('CE open', 'multiplier', optInMultiplier);
  requireArgument('CE open', 'prices.high', inHigh);
  requireHistory('CE open', 'prices.high', inHigh.length);
  requireArgument('CE open', 'prices.low', inLow);
  requireArgument('CE open', 'prices.close', inClose);
  requireHistoryLength('CE open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CE open', 'prices.close', inClose.length, inHigh.length);
  return ceOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod, optInMultiplier);
}

/** @internal */
export function ceOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInMultiplier: number,
  outRealLong: Float64Array,
  outRealShort: Float64Array,
  core: Core = Core.DEFAULT,
): CeStream {
  optInTimePeriod = requireInt32('CE openAndFill', 'timePeriod', optInTimePeriod);
  optInMultiplier = requireReal('CE openAndFill', 'multiplier', optInMultiplier);
  requireArgument('CE openAndFill', 'prices.high', inHigh);
  requireHistory('CE openAndFill', 'prices.high', inHigh.length);
  requireArgument('CE openAndFill', 'prices.low', inLow);
  requireArgument('CE openAndFill', 'prices.close', inClose);
  const guardLookback = ceLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (guardLookback < 0) {
    throw rejectedParams('CE openAndFill', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  const guardOutLen = openFillCount('CE openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('CE openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CE openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('CE openAndFill', 'outLong', outRealLong, guardOutLen, Float64Array);
  requireOutput('CE openAndFill', 'outShort', outRealShort, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outRealLong.buffer === inHighF64.buffer && outRealLong.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outLong', 'prices.high');
  }
  if (outRealLong.buffer === inLowF64.buffer && outRealLong.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outLong', 'prices.low');
  }
  if (outRealLong.buffer === inCloseF64.buffer && outRealLong.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outLong', 'prices.close');
  }
  if (outRealShort.buffer === inHighF64.buffer && outRealShort.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outShort', 'prices.high');
  }
  if (outRealShort.buffer === inLowF64.buffer && outRealShort.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outShort', 'prices.low');
  }
  if (outRealShort.buffer === inCloseF64.buffer && outRealShort.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outShort', 'prices.close');
  }
  if (outRealLong.buffer === outRealShort.buffer && outRealLong.byteOffset === outRealShort.byteOffset) {
    throw sharedMemory('CE openAndFill', 'outLong', 'outShort');
  }
  if (guardOutLen > 0 && overlaps(outRealLong, inHighF64)) {
    throw sharedMemory('CE openAndFill', 'outLong', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealLong, inLowF64)) {
    throw sharedMemory('CE openAndFill', 'outLong', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealLong, inCloseF64)) {
    throw sharedMemory('CE openAndFill', 'outLong', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealShort, inHighF64)) {
    throw sharedMemory('CE openAndFill', 'outShort', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealShort, inLowF64)) {
    throw sharedMemory('CE openAndFill', 'outShort', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealShort, inCloseF64)) {
    throw sharedMemory('CE openAndFill', 'outShort', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealLong, outRealShort)) {
    throw sharedMemory('CE openAndFill', 'outLong', 'outShort');
  }
  return ceOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, optInMultiplier, new MInteger(), new MInteger(), outRealLong, outRealShort);
}

/**
 * Opens a live CE stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ce} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CeOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ceLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or histories of different lengths.
 *
 * @example
 * ```ts
 * import { ceOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = ceOpen({ high, low, close }, { timePeriod: 22, multiplier: 3 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function ceOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CeOptions): CeStream {
  requireArgument('CE open', 'prices', prices);
  const o = ceOptionsOf('CE open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMultiplier = orDefault(o.multiplier, Core.REAL_DEFAULT);
  const core = coreOf('CE open', o.core);
  return ceOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, optInMultiplier, core);
}

/**
 * {@link ceOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link ce}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CeOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ce} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ceLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range,
 *   histories of different lengths or a buffer too short, of the wrong type or
 *   starting where another buffer or a `Float64Array` input starts, or, on a history
 *   long enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { ceOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, outLong, outShort } = ceOpenAndFill({ high, low, close }, {
 *   timePeriod: 22,
 *   multiplier: 3,
 * });
 * // outLong[k] is the value at bar begIdx + k
 * ```
 */
export function ceOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CeOptions): CeResult & { stream: CeStream } {
  requireArgument('CE openAndFill', 'prices', prices);
  const o = ceOptionsOf('CE openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMultiplier = orDefault(o.multiplier, Core.REAL_DEFAULT);
  const core = coreOf('CE openAndFill', o.core);
  const capacity = fillCapacity(ceLookbackPositional(optInTimePeriod, optInMultiplier, core), prices.high, prices.low, prices.close);
  const outRealLong = o.outLong === undefined ? new Float64Array(capacity) : o.outLong;
  const outRealShort = o.outShort === undefined ? new Float64Array(capacity) : o.outShort;
  const stream = ceOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, optInMultiplier, outRealLong, outRealShort, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outLong: range.count === outRealLong.length ? outRealLong : outRealLong.subarray(0, range.count), outShort: range.count === outRealShort.length ? outRealShort : outRealShort.subarray(0, range.count) };
}
