// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, nonFiniteBars, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { linearregLookbackPositional } from '../shared/linearreg.ts';
import { LinearregStream, linearregOpenAndFillInternal } from '../stream/linearreg.ts';
import { MidpriceStream, midpriceOpenAndFillInternal } from '../stream/midprice.ts';
import { smaPositional } from '../batch/sma.ts';
import { SmaStream, smaOpenAndFillInternal, smaOpenInternal, smaPeekTape, smaStepTape, smaTapeDetach, smaTapeEvent } from '../stream/sma.ts';
import { StddevStream, stddevOpenAndFillInternal } from '../stream/stddev.ts';
import { TrangeStream, trangeOpenAndFillInternal } from '../stream/trange.ts';
import { VarStream } from '../stream/var.ts';
import { PARAM_RANGES, sqzmomLookbackPositional, sqzmomOptionsOf } from '../shared/sqzmom.ts';
import type { SqzmomOptions, SqzmomResult } from '../shared/sqzmom.ts';
import type { sqzmom } from '../batch/sqzmom.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live SQZMOM stream: one value per closed bar, bit-identical to {@link sqzmom}
 * over the same series. Open it with {@link sqzmomOpen} or
 * {@link sqzmomOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sqzmom](https://ta-lib.org/functions/sqzmom).
 */
export class SqzmomStream {
  /** @internal */
  optInNbDev: number = 0;
  /** @internal */
  optInFactorWide: number = 0;
  /** @internal */
  optInFactorNormal: number = 0;
  /** @internal */
  optInFactorNarrow: number = 0;
  /** @internal */
  cur_outMomentum: number = 0;
  /** @internal */
  cur_outSqueeze: number = 0;
  /** @internal */
  sub0!: MidpriceStream;
  /** @internal */
  sub1!: SmaStream;
  /** @internal */
  sub2!: TrangeStream;
  /** @internal */
  sub3!: SmaStream;
  /** @internal */
  sub4!: SmaStream;
  /** @internal */
  sub5!: StddevStream;
  /** @internal */
  sub6!: LinearregStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): SqzmomStream {
    return new SqzmomStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link sqzmom} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SQZMOM advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Closing price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link SqzmomOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: SqzmomOut): SqzmomOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return sqzmomUpdateEvent(this, high, low, close, out);
    }
    sqzmomStepImpl(this, high, low, close);
    this.left = left - 1;
    if (out === undefined) {
      out = new SqzmomOut();
    }
    out.outMomentum = this.cur_outMomentum;
    out.outSqueeze = this.cur_outSqueeze;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Closing price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link SqzmomOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: SqzmomOut): SqzmomOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('SQZMOM peek', 'SqzmomOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low) || !finite(close)) {
      throw nonFiniteBars('SQZMOM peek', 'high low close', high, low, close);
    }
    const sp = this;
    const cur_tempDev = sp.sub0.peek(high, low);
    const cur_tempKCM = sp.sub1.peek(close);
    const cur_tempWork = sp.sub2.peek(high, low, close);
    const cur_tempWork2 = sp.sub3.peek(cur_tempWork);
    const sub5 = sp.sub5;
    const win = sub5.sub0;
    const cur_tempMid = smaPeekTape(sp.sub4, win.x_inReal, win.i, win.xMask, close);
    const cur_tempSD = sub5.peek(close);
    const cur_outMomentum = sp.sub6.peek(close - (cur_tempDev + cur_tempKCM) / 2.0);
    const dev = cur_tempSD * sp.optInNbDev;
    const up = cur_tempMid + dev;
    const lo = cur_tempMid - dev;
    const optInFactorNarrow = sp.optInFactorNarrow;
    let cur_outSqueeze = 0;
    if (lo > cur_tempKCM - optInFactorNarrow * cur_tempWork2 && up < cur_tempKCM + optInFactorNarrow * cur_tempWork2) {
      cur_outSqueeze = 3;
    } else {
      const optInFactorNormal = sp.optInFactorNormal;
      if (lo > cur_tempKCM - optInFactorNormal * cur_tempWork2 && up < cur_tempKCM + optInFactorNormal * cur_tempWork2) {
        cur_outSqueeze = 2;
      } else {
        const term = sp.optInFactorWide * cur_tempWork2;
        if (lo > cur_tempKCM - term && up < cur_tempKCM + term) {
          cur_outSqueeze = 1;
        } else if (lo < cur_tempKCM - term && up > cur_tempKCM + term) {
          cur_outSqueeze = -1;
        }
      }
    }
    if (out === undefined) {
      out = new SqzmomOut();
    }
    out.outMomentum = cur_outMomentum;
    out.outSqueeze = cur_outSqueeze;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link SqzmomOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: SqzmomOut): SqzmomOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('SQZMOM value', 'SqzmomOut');
    }
    if (out === undefined) {
      out = new SqzmomOut();
    }
    out.outMomentum = this.cur_outMomentum;
    out.outSqueeze = this.cur_outSqueeze;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): SqzmomStream {
    const c = new SqzmomStream();
    c.optInNbDev = this.optInNbDev;
    c.optInFactorWide = this.optInFactorWide;
    c.optInFactorNormal = this.optInFactorNormal;
    c.optInFactorNarrow = this.optInFactorNarrow;
    c.cur_outMomentum = this.cur_outMomentum;
    c.cur_outSqueeze = this.cur_outSqueeze;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.sub2 = this.sub2.clone();
    c.sub3 = this.sub3.clone();
    c.sub4 = this.sub4.clone();
    c.sub5 = this.sub5.clone();
    c.sub6 = this.sub6.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one SQZMOM bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class SqzmomOut {
  /** Linear regression of the close against the Donchian/SMA anchor. */
  outMomentum: number = NaN;
  /** Compression level: 3 narrow, 2 normal, 1 wide, -1 released, 0 otherwise. */
  outSqueeze: number = NaN;
}

function sqzmomUpdateEvent(sp: SqzmomStream, high: number, low: number, close: number, out?: SqzmomOut): SqzmomOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('SQZMOM update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('SQZMOM update', 'SqzmomOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('SQZMOM update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  sqzmomStepImpl(sp, high, low, close);
  sp.left--;
  if (out === undefined) {
    out = new SqzmomOut();
  }
  out.outMomentum = sp.cur_outMomentum;
  out.outSqueeze = sp.cur_outSqueeze;
  return out;
}

function sqzmomWindowEvent(tap: SmaStream, win: VarStream): void {
  const count = tap.nextEvent - tap.left;
  const left = smaTapeEvent(tap, win.x_inReal, win.i, win.xMask);
  tap.nextEvent = count + left;
  tap.left = left;
}

function sqzmomStepImpl(sp: SqzmomStream, inHigh: number, inLow: number, inClose: number): void {
  const cur_tempDev = sp.sub0.step(inHigh, inLow);
  const cur_tempKCM = sp.sub1.step(inClose);
  const cur_tempDev2 = inClose - (cur_tempDev + cur_tempKCM) / 2.0;
  const cur_tempWork = sp.sub2.step(inHigh, inLow, inClose);
  const cur_tempWork2 = sp.sub3.update(cur_tempWork);
  const sub5 = sp.sub5;
  const win = sub5.sub0;
  const tap = sp.sub4;
  const cur_tempMid = smaStepTape(tap, win.x_inReal, win.i, win.xMask, inClose);
  const cur_tempSD = Math.sqrt(sub5.sub0.step(inClose));
  if (tap.left < 0) {
    sqzmomWindowEvent(tap, win);
  }
  const cur_outMomentum = sp.sub6.update(cur_tempDev2);
  const dev = cur_tempSD * sp.optInNbDev;
  const up = cur_tempMid + dev;
  const lo = cur_tempMid - dev;
  const optInFactorNarrow = sp.optInFactorNarrow;
  let cur_outSqueeze = 0;
  if (lo > cur_tempKCM - optInFactorNarrow * cur_tempWork2 && up < cur_tempKCM + optInFactorNarrow * cur_tempWork2) {
    cur_outSqueeze = 3;
  } else {
    const optInFactorNormal = sp.optInFactorNormal;
    if (lo > cur_tempKCM - optInFactorNormal * cur_tempWork2 && up < cur_tempKCM + optInFactorNormal * cur_tempWork2) {
      cur_outSqueeze = 2;
    } else {
      const term = sp.optInFactorWide * cur_tempWork2;
      if (lo > cur_tempKCM - term && up < cur_tempKCM + term) {
        cur_outSqueeze = 1;
      } else if (lo < cur_tempKCM - term && up > cur_tempKCM + term) {
        cur_outSqueeze = -1;
      }
    }
  }
  sp.cur_outMomentum = cur_outMomentum;
  sp.cur_outSqueeze = cur_outSqueeze;
}

function sqzmomOpenImpl(
  sp: SqzmomStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMomentum: Float64Array,
  outSqueeze: Int32Array,
  outStride: number,
): RetCode {
  let lookbackTotal = 0;
  let stageLookback = 0;
  let stageIdx = 0;
  let stageLen = 0;
  let i = 0;
  let n = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  const kcmNb = new MInteger();
  const sdNb = new MInteger();
  let kcmShift = 0;
  let tempDev!: Float64Array;
  let tempWork!: Float64Array;
  let tempKCM!: Float64Array;
  let tempMid!: Float64Array;
  let tempSD!: Float64Array;
  let dev = 0;
  let up = 0;
  let lo = 0;
  let centre = 0;
  let band = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInBBPeriod === Core.INTEGER_DEFAULT) {
    optInBBPeriod = 20;
  } else if (optInBBPeriod < 2 || optInBBPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 2.0;
  } else if (!(optInNbDev >= 0e0 && optInNbDev <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInKCPeriod === Core.INTEGER_DEFAULT) {
    optInKCPeriod = 20;
  } else if (optInKCPeriod < 2 || optInKCPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFactorWide === Core.REAL_DEFAULT) {
    optInFactorWide = 2.0;
  } else if (!(optInFactorWide >= 0e0 && optInFactorWide <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInFactorNormal === Core.REAL_DEFAULT) {
    optInFactorNormal = 1.5;
  } else if (!(optInFactorNormal >= 0e0 && optInFactorNormal <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInFactorNarrow === Core.REAL_DEFAULT) {
    optInFactorNarrow = 1.0;
  } else if (!(optInFactorNarrow >= 0e0 && optInFactorNarrow <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outMomentum = outStride === 1 ? outMomentum : new Float64Array(historyLen);
  const sc_outSqueeze = outStride === 1 ? outSqueeze : new Int32Array(historyLen);
  let lagNb0 = 0;
  let lagNb1 = 0;
  let lagNb2 = 0;
  let lagNb3 = 0;
  let lagNb4 = 0;
  let lagNb5 = 0;
  /* Each rolling statistic is a call to the shipped function, so it carries
   * that function's own arithmetic bit for bit:
   *
   *   BBU, BBL = sma(close, b) +/- nbdev * stddev(close, b, 1.0)
   *   KCM      = sma(close, k)
   *   BAND     = sma(trange(high,low,close), k)      the simple mean of TR
   *   DMID     = midprice(high, low, k)
   *   DEV      = close - (DMID + KCM)/2
   *   momentum = linearreg(DEV, k)
   *
   * A composed sub-call cannot be handed an MA-type constant, so the bands
   * are the sma + stddev pair and not a bbands call.
   *
   * Two chains need their input one window earlier than the first output bar:
   * sma(k) over TR, and linearreg(k) over DEV. Both windows are k-1 long, so
   * one staged range serves both.
   */
  /* A channel wider than the one it should nest in breaks the ladder: a bar
   * could then be inside "narrow" and outside "normal". Ties are allowed, and
   * wide == normal is the classic on/off/none squeeze.
   */
  if (optInFactorNormal > optInFactorWide || optInFactorNarrow > optInFactorNormal) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core);
  if (lookbackTotal > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  n = endIdx - startIdx + 1;
  stageLookback = linearregLookbackPositional(optInKCPeriod, core);
  stageIdx = startIdx - stageLookback;
  stageLen = n + stageLookback;
  tempDev = new Float64Array(stageLen);
  tempWork = new Float64Array(stageLen);
  tempKCM = new Float64Array(stageLen);
  tempMid = new Float64Array(n);
  tempSD = new Float64Array(n);
  /* The momentum anchor: the Donchian midpoint and the Keltner centre, averaged.
   * midprice is bit-identical to donchian's middle band.
   */
  lagNb0 = endIdx + 1;
  const sub0 = midpriceOpenAndFillInternal(core, inHigh, inLow, stageIdx, optInKCPeriod, outBegIdx, outNBElement, tempDev);
  lagNb1 = outNBElement.value;
  const sub1 = smaOpenAndFillInternal(core, inClose, stageIdx, optInKCPeriod, tempBegIdx, kcmNb, tempKCM);
  lagNb2 = kcmNb.value;
  /* DEV, over the staged range. The close is read at the index midprice
   * reported for the range, which is what lets this loop stream: keep
   * outBegIdx as midprice's receiver, and reuse it for no call above here.
   */
  if (stageLen < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb0 - stageLen - outBegIdx.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb2 - stageLen !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb1 - stageLen !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < stageLen; i += 1) {
    tempDev[i] = inClose[outBegIdx.value + i] - (tempDev[i] + tempKCM[i]) / 2.0;
  }
  /* The compression band: the simple mean of the true range, not an ATR.
   * trange's own lookback is 1, and stageIdx is at least 1 because the
   * compression chain alone puts lookbackTotal at k or more.
   */
  const sub2 = trangeOpenAndFillInternal(core, inHigh, inLow, inClose, stageIdx, tempBegIdx, tempNbElement, tempWork);
  lagNb3 = tempNbElement.value;
  const sub3 = smaOpenInternal(core, tempWork.slice(0, (stageLen - 1) + 1), 0, optInKCPeriod);
  if (lagNb3 - 1 - (stageLen - 1) !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  const _xr0 = smaPositional(0, stageLen - 1, tempWork, optInKCPeriod, tempWork, core);
  tempBegIdx.value = _xr0.begIdx;
  tempNbElement.value = _xr0.count;
  const sub4 = smaOpenAndFillInternal(core, inClose, startIdx, optInBBPeriod, tempBegIdx, tempNbElement, tempMid);
  lagNb4 = tempNbElement.value;
  const sub5 = stddevOpenAndFillInternal(core, inClose, startIdx, optInBBPeriod, 1.0, tempBegIdx, sdNb, tempSD);
  lagNb5 = sdNb.value;
  /* The centre is staged one regression window early; the shift puts it on
   * the bar the bands are on.
   */
  kcmShift = kcmNb.value - sdNb.value;
  /* LAST of the calls, because it is the first to write a caller buffer. Every
   * read of high, low and close is above it, so an output aliased onto one of
   * them -- which the abstract layer tests on purpose -- is still intact when it
   * is read.
   *
   * The regression window closes on the first output bar, so entering it at 0 of
   * the staged range puts its first fitted value on startIdx.
   */
  const sub6 = linearregOpenAndFillInternal(core, tempDev.slice(0, (stageLen - 1) + 1), 0, optInKCPeriod, tempBegIdx, tempNbElement, sc_outMomentum);
  /* The ordinal. Every comparison is strict: a band exactly on a channel
   * edge is not inside that channel and not outside it either.
   *
   * Keep the deviation a rounded product added to and subtracted from the
   * middle band, as bbands does. Written as one expression per band, the
   * upper one contracts into a fused multiply-add and the lower one cannot,
   * and a band within one ulp of an edge then changes level.
   */
  if (n < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb5 - n !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb4 - n !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb2 - n - kcmShift !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < n; i += 1) {
    dev = tempSD[i] * optInNbDev;
    up = tempMid[i] + dev;
    lo = tempMid[i] - dev;
    centre = tempKCM[i + kcmShift];
    band = tempWork[i];
    if (lo > centre - optInFactorNarrow * band && up < centre + optInFactorNarrow * band) {
      sc_outSqueeze[i] = 3;
    } else if (lo > centre - optInFactorNormal * band && up < centre + optInFactorNormal * band) {
      sc_outSqueeze[i] = 2;
    } else if (lo > centre - optInFactorWide * band && up < centre + optInFactorWide * band) {
      sc_outSqueeze[i] = 1;
    } else if (lo < centre - optInFactorWide * band && up > centre + optInFactorWide * band) {
      sc_outSqueeze[i] = -1;
    } else {
      sc_outSqueeze[i] = 0;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = n;
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInNbDev = optInNbDev;
  sp.optInFactorWide = optInFactorWide;
  sp.optInFactorNormal = optInFactorNormal;
  sp.optInFactorNarrow = optInFactorNarrow;
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.sub2 = sub2;
  sp.sub3 = sub3;
  sp.sub4 = sub4;
  sp.sub5 = sub5;
  sp.sub6 = sub6;
  const average: object = sp.sub4;
  if (average instanceof SmaStream) {
    if (smaTapeDetach(average) > sp.sub5.sub0.xMask + 1) {
      return RetCode.INTERNAL_ERROR;
    }
  }
  sp.cur_outMomentum = sc_outMomentum[outNBElement.value - 1];
  sp.cur_outSqueeze = sc_outSqueeze[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function sqzmomOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMomentum: Float64Array,
  outSqueeze: Int32Array,
): SqzmomStream {
  const sp = SqzmomStream.of();
  const retCode = sqzmomOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, outBegIdx, outNBElement, outMomentum, outSqueeze, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SQZMOM openAndFill', inHigh.length, startIdx, sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core));
  }
  if (retCode === RetCode.BAD_PARAM && sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core) < 0) {
    throw rejectedParams('SQZMOM openAndFill', PARAM_RANGES, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
  }
  throw streamFailure('SQZMOM openAndFill', retCode);
}

/** @internal */
export function sqzmomOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
): SqzmomStream {
  const sp = SqzmomStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outMomentum = new Float64Array(1);
  const sink_outSqueeze = new Int32Array(1);
  const retCode = sqzmomOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, outBegIdx, outNBElement, sink_outMomentum, sink_outSqueeze, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SQZMOM open', inHigh.length, startIdx, sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core));
  }
  if (retCode === RetCode.BAD_PARAM && sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core) < 0) {
    throw rejectedParams('SQZMOM open', PARAM_RANGES, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
  }
  throw streamFailure('SQZMOM open', retCode);
}

/** @internal */
export function sqzmomOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
  core: Core = Core.DEFAULT,
): SqzmomStream {
  optInBBPeriod = requireInt32('SQZMOM open', 'bbPeriod', optInBBPeriod);
  optInNbDev = requireReal('SQZMOM open', 'nbDev', optInNbDev);
  optInKCPeriod = requireInt32('SQZMOM open', 'kcPeriod', optInKCPeriod);
  optInFactorWide = requireReal('SQZMOM open', 'factorWide', optInFactorWide);
  optInFactorNormal = requireReal('SQZMOM open', 'factorNormal', optInFactorNormal);
  optInFactorNarrow = requireReal('SQZMOM open', 'factorNarrow', optInFactorNarrow);
  requireArgument('SQZMOM open', 'prices.high', inHigh);
  requireHistory('SQZMOM open', 'prices.high', inHigh.length);
  requireArgument('SQZMOM open', 'prices.low', inLow);
  requireArgument('SQZMOM open', 'prices.close', inClose);
  if (sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core) < 0) {
    throw rejectedParams('SQZMOM open', PARAM_RANGES, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
  }
  requireHistoryLength('SQZMOM open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('SQZMOM open', 'prices.close', inClose.length, inHigh.length);
  return sqzmomOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
}

/** @internal */
export function sqzmomOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
  outMomentum: Float64Array,
  outSqueeze: Int32Array,
  core: Core = Core.DEFAULT,
): SqzmomStream {
  optInBBPeriod = requireInt32('SQZMOM openAndFill', 'bbPeriod', optInBBPeriod);
  optInNbDev = requireReal('SQZMOM openAndFill', 'nbDev', optInNbDev);
  optInKCPeriod = requireInt32('SQZMOM openAndFill', 'kcPeriod', optInKCPeriod);
  optInFactorWide = requireReal('SQZMOM openAndFill', 'factorWide', optInFactorWide);
  optInFactorNormal = requireReal('SQZMOM openAndFill', 'factorNormal', optInFactorNormal);
  optInFactorNarrow = requireReal('SQZMOM openAndFill', 'factorNarrow', optInFactorNarrow);
  requireArgument('SQZMOM openAndFill', 'prices.high', inHigh);
  requireHistory('SQZMOM openAndFill', 'prices.high', inHigh.length);
  requireArgument('SQZMOM openAndFill', 'prices.low', inLow);
  requireArgument('SQZMOM openAndFill', 'prices.close', inClose);
  const guardLookback = sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core);
  if (guardLookback < 0) {
    throw rejectedParams('SQZMOM openAndFill', PARAM_RANGES, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
  }
  const guardOutLen = openFillCount('SQZMOM openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('SQZMOM openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('SQZMOM openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('SQZMOM openAndFill', 'outMomentum', outMomentum, guardOutLen, Float64Array);
  requireOutput('SQZMOM openAndFill', 'outSqueeze', outSqueeze, guardOutLen, Int32Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outMomentum.buffer === inHighF64.buffer && outMomentum.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'prices.high');
  }
  if (outMomentum.buffer === inLowF64.buffer && outMomentum.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'prices.low');
  }
  if (outMomentum.buffer === inCloseF64.buffer && outMomentum.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'prices.close');
  }
  if (outSqueeze.buffer === inHighF64.buffer && outSqueeze.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outSqueeze', 'prices.high');
  }
  if (outSqueeze.buffer === inLowF64.buffer && outSqueeze.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outSqueeze', 'prices.low');
  }
  if (outSqueeze.buffer === inCloseF64.buffer && outSqueeze.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outSqueeze', 'prices.close');
  }
  if (outMomentum.buffer === outSqueeze.buffer && outMomentum.byteOffset === outSqueeze.byteOffset) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'outSqueeze');
  }
  if (guardOutLen > 0 && overlaps(outMomentum, inHighF64)) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outMomentum, inLowF64)) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outMomentum, inCloseF64)) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outSqueeze, inHighF64)) {
    throw sharedMemory('SQZMOM openAndFill', 'outSqueeze', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outSqueeze, inLowF64)) {
    throw sharedMemory('SQZMOM openAndFill', 'outSqueeze', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outSqueeze, inCloseF64)) {
    throw sharedMemory('SQZMOM openAndFill', 'outSqueeze', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outMomentum, outSqueeze)) {
    throw sharedMemory('SQZMOM openAndFill', 'outMomentum', 'outSqueeze');
  }
  return sqzmomOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, new MInteger(), new MInteger(), outMomentum, outSqueeze);
}

/**
 * Opens a live SQZMOM stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link sqzmom} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Closing
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SqzmomOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `sqzmomLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { sqzmomOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = sqzmomOpen({ high, low, close }, {
 *   bbPeriod: 20,
 *   nbDev: 2,
 *   kcPeriod: 20,
 *   factorWide: 2,
 *   factorNormal: 1.5,
 *   factorNarrow: 1,
 * });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function sqzmomOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SqzmomOptions): SqzmomStream {
  requireArgument('SQZMOM open', 'prices', prices);
  const o = sqzmomOptionsOf('SQZMOM open', options);
  const optInBBPeriod = orDefault(o.bbPeriod, Core.INTEGER_DEFAULT);
  const optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const optInKCPeriod = orDefault(o.kcPeriod, Core.INTEGER_DEFAULT);
  const optInFactorWide = orDefault(o.factorWide, Core.REAL_DEFAULT);
  const optInFactorNormal = orDefault(o.factorNormal, Core.REAL_DEFAULT);
  const optInFactorNarrow = orDefault(o.factorNarrow, Core.REAL_DEFAULT);
  const core = coreOf('SQZMOM open', o.core);
  return sqzmomOpenPositional(prices.high, prices.low, prices.close, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core);
}

/**
 * {@link sqzmomOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link sqzmom}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Closing
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SqzmomOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link sqzmom} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `sqzmomLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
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
 * import { sqzmomOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outMomentum,
 *   outSqueeze,
 * } = sqzmomOpenAndFill({ high, low, close }, {
 *   bbPeriod: 20,
 *   nbDev: 2,
 *   kcPeriod: 20,
 *   factorWide: 2,
 *   factorNormal: 1.5,
 *   factorNarrow: 1,
 * });
 * // outMomentum[k] is the value at bar begIdx + k
 * ```
 */
export function sqzmomOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SqzmomOptions): SqzmomResult & { stream: SqzmomStream } {
  requireArgument('SQZMOM openAndFill', 'prices', prices);
  const o = sqzmomOptionsOf('SQZMOM openAndFill', options);
  const optInBBPeriod = orDefault(o.bbPeriod, Core.INTEGER_DEFAULT);
  const optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const optInKCPeriod = orDefault(o.kcPeriod, Core.INTEGER_DEFAULT);
  const optInFactorWide = orDefault(o.factorWide, Core.REAL_DEFAULT);
  const optInFactorNormal = orDefault(o.factorNormal, Core.REAL_DEFAULT);
  const optInFactorNarrow = orDefault(o.factorNarrow, Core.REAL_DEFAULT);
  const core = coreOf('SQZMOM openAndFill', o.core);
  const capacity = fillCapacity(sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core), prices.high, prices.low, prices.close);
  const outMomentum = o.outMomentum === undefined ? new Float64Array(capacity) : o.outMomentum;
  const outSqueeze = o.outSqueeze === undefined ? new Int32Array(capacity) : o.outSqueeze;
  const stream = sqzmomOpenAndFillPositional(prices.high, prices.low, prices.close, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, outMomentum, outSqueeze, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outMomentum: range.count === outMomentum.length ? outMomentum : outMomentum.subarray(0, range.count), outSqueeze: range.count === outSqueeze.length ? outSqueeze : outSqueeze.subarray(0, range.count) };
}
