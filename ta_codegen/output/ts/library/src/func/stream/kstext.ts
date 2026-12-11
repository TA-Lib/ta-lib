// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation, MAType, MATypes } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { MaStream, maOpenAndFillInternal, maOpenInternal } from '../stream/ma.ts';
import { RocStream, rocOpenAndFillInternal } from '../stream/roc.ts';
import { PARAM_RANGES, kstextLookbackPositional, kstextOptionsOf } from '../shared/kstext.ts';
import type { KstextOptions, KstextResult } from '../shared/kstext.ts';
import type { kstext } from '../batch/kstext.ts';

/**** Streaming API *****/

/**
 * A live KSTEXT stream: one value per closed bar, bit-identical to {@link kstext}
 * over the same series. Open it with {@link kstextOpen} or
 * {@link kstextOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kstext](https://ta-lib.org/functions/kstext).
 */
export class KstextStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInROC1Period: number = 0;
  /** @internal */
  optInROC2Period: number = 0;
  /** @internal */
  optInROC3Period: number = 0;
  /** @internal */
  optInROC4Period: number = 0;
  /** @internal */
  optInMA1Period: number = 0;
  /** @internal */
  optInMA2Period: number = 0;
  /** @internal */
  optInMA3Period: number = 0;
  /** @internal */
  optInMA4Period: number = 0;
  /** @internal */
  optInSignalPeriod: number = 0;
  /** @internal */
  optInROCMAType: number = 0;
  /** @internal */
  optInSignalMAType: number = 0;
  /** @internal */
  cur_outKST: number = 0;
  /** @internal */
  cur_outKSTSignal: number = 0;
  /** @internal */
  sub0!: RocStream;
  /** @internal */
  sub1!: MaStream;
  /** @internal */
  sub2!: RocStream;
  /** @internal */
  sub3!: MaStream;
  /** @internal */
  sub4!: RocStream;
  /** @internal */
  sub5!: MaStream;
  /** @internal */
  sub6!: RocStream;
  /** @internal */
  sub7!: MaStream;
  /** @internal */
  sub8!: MaStream;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): KstextStream {
    return new KstextStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link kstext} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('KSTEXT advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Source price series (canonically the
   *   close)
   * @param out - Receives the outputs and is returned; a new {@link KstextOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: KstextOut): KstextOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('KSTEXT update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KSTEXT update', 'KstextOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('KSTEXT update', 'real');
    }
    kstextStepImpl(this, real);
    this.outRangeCount++;
    if (out === undefined) {
      out = new KstextOut();
    }
    out.outKst = this.cur_outKST;
    out.outKstSignal = this.cur_outKSTSignal;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series (canonically the
   *   close)
   * @param out - Receives the outputs and is returned; a new {@link KstextOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: KstextOut): KstextOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KSTEXT peek', 'KstextOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('KSTEXT peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_kstBuffer = 0;
    let cur_tempBuffer = 0;
    let cur_outKSTSignal = 0;
    let cur_outKST = 0;
    cur_kstBuffer = sp.sub0.peek(inReal);
    cur_kstBuffer = sp.sub1.peek(cur_kstBuffer);
    cur_tempBuffer = sp.sub2.peek(inReal);
    cur_tempBuffer = sp.sub3.peek(cur_tempBuffer);
    cur_kstBuffer = cur_kstBuffer + 2.0 * cur_tempBuffer;
    cur_tempBuffer = sp.sub4.peek(inReal);
    cur_tempBuffer = sp.sub5.peek(cur_tempBuffer);
    {
      const _a: number = 3.0, _b: number = cur_tempBuffer, _c: number = cur_kstBuffer;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      cur_kstBuffer = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    cur_tempBuffer = sp.sub6.peek(inReal);
    cur_tempBuffer = sp.sub7.peek(cur_tempBuffer);
    cur_kstBuffer = cur_kstBuffer + 4.0 * cur_tempBuffer;
    cur_outKSTSignal = sp.sub8.peek(cur_kstBuffer);
    cur_outKST = cur_kstBuffer;
    if (out === undefined) {
      out = new KstextOut();
    }
    out.outKst = cur_outKST;
    out.outKstSignal = cur_outKSTSignal;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link KstextOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: KstextOut): KstextOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KSTEXT value', 'KstextOut');
    }
    if (out === undefined) {
      out = new KstextOut();
    }
    out.outKst = this.cur_outKST;
    out.outKstSignal = this.cur_outKSTSignal;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): KstextStream {
    const c = new KstextStream(this.core);
    c.optInROC1Period = this.optInROC1Period;
    c.optInROC2Period = this.optInROC2Period;
    c.optInROC3Period = this.optInROC3Period;
    c.optInROC4Period = this.optInROC4Period;
    c.optInMA1Period = this.optInMA1Period;
    c.optInMA2Period = this.optInMA2Period;
    c.optInMA3Period = this.optInMA3Period;
    c.optInMA4Period = this.optInMA4Period;
    c.optInSignalPeriod = this.optInSignalPeriod;
    c.optInROCMAType = this.optInROCMAType;
    c.optInSignalMAType = this.optInSignalMAType;
    c.cur_outKST = this.cur_outKST;
    c.cur_outKSTSignal = this.cur_outKSTSignal;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.sub2 = this.sub2.clone();
    c.sub3 = this.sub3.clone();
    c.sub4 = this.sub4.clone();
    c.sub5 = this.sub5.clone();
    c.sub6 = this.sub6.clone();
    c.sub7 = this.sub7.clone();
    c.sub8 = this.sub8.clone();
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one KSTEXT bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class KstextOut {
  /** Know Sure Thing line. */
  outKst: number = NaN;
  /** Signal line: MA of the line. */
  outKstSignal: number = NaN;
}

function kstextStepImpl(sp: KstextStream, inReal: number): void {
  let cur_kstBuffer = 0;
  let cur_tempBuffer = 0;
  let cur_outKSTSignal = 0;
  cur_kstBuffer = sp.sub0.update(inReal);
  cur_kstBuffer = sp.sub1.update(cur_kstBuffer);
  cur_tempBuffer = sp.sub2.update(inReal);
  cur_tempBuffer = sp.sub3.update(cur_tempBuffer);
  cur_kstBuffer = cur_kstBuffer + 2.0 * cur_tempBuffer;
  cur_tempBuffer = sp.sub4.update(inReal);
  cur_tempBuffer = sp.sub5.update(cur_tempBuffer);
  {
    const _a: number = 3.0, _b: number = cur_tempBuffer, _c: number = cur_kstBuffer;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    cur_kstBuffer = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  cur_tempBuffer = sp.sub6.update(inReal);
  cur_tempBuffer = sp.sub7.update(cur_tempBuffer);
  cur_kstBuffer = cur_kstBuffer + 4.0 * cur_tempBuffer;
  cur_outKSTSignal = sp.sub8.update(cur_kstBuffer);
  sp.cur_outKST = cur_kstBuffer;
  sp.cur_outKSTSignal = cur_outKSTSignal;
}

function kstextOpenImpl(
  sp: KstextStream,
  inReal: Float64Array,
  startIdx: number,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: number,
  optInSignalMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let kstBuffer!: Float64Array;
  let tempBuffer!: Float64Array;
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let lookbackMA = 0;
  let sigStart = 0;
  let rocStart1 = 0;
  let rocStart2 = 0;
  let rocStart3 = 0;
  let rocStart4 = 0;
  let lookbackMA1 = 0;
  let lookbackMA2 = 0;
  let lookbackMA3 = 0;
  let lookbackMA4 = 0;
  let tempInteger = 0;
  const tempBegIdx = new MInteger();
  const rocNb = new MInteger();
  const kstNb = new MInteger();
  const legNb = new MInteger();
  const sigNb = new MInteger();
  let i = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 10;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 15;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC3Period === Core.INTEGER_DEFAULT) {
    optInROC3Period = 20;
  } else if (optInROC3Period < 1 || optInROC3Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC4Period === Core.INTEGER_DEFAULT) {
    optInROC4Period = 30;
  } else if (optInROC4Period < 1 || optInROC4Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA1Period === Core.INTEGER_DEFAULT) {
    optInMA1Period = 10;
  } else if (optInMA1Period < 1 || optInMA1Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA2Period === Core.INTEGER_DEFAULT) {
    optInMA2Period = 10;
  } else if (optInMA2Period < 1 || optInMA2Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA3Period === Core.INTEGER_DEFAULT) {
    optInMA3Period = 10;
  } else if (optInMA3Period < 1 || optInMA3Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA4Period === Core.INTEGER_DEFAULT) {
    optInMA4Period = 15;
  } else if (optInMA4Period < 1 || optInMA4Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROCMAType === Core.INTEGER_DEFAULT || optInROCMAType === MAType.DEFAULT) {
    optInROCMAType = MAType.SMA;
  } else if (optInROCMAType < MATypes.Min || optInROCMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalMAType === Core.INTEGER_DEFAULT || optInSignalMAType === MAType.DEFAULT) {
    optInSignalMAType = MAType.SMA;
  } else if (optInSignalMAType < MATypes.Min || optInSignalMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType as MAType, optInSignalMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outKST = outStride === 1 ? outKST : new Float64Array(historyLen);
  const sc_outKSTSignal = outStride === 1 ? outKSTSignal : new Float64Array(historyLen);
  let lagNb0 = 0;
  let lagNb1 = 0;
  let lagNb2 = 0;
  let lagNb3 = 0;
  let lagNb4 = 0;
  /* With every type SMA this is bit-exact with kst(): each leg's average
   * starts on the first bar the signal consumes, and the line accumulates
   * its legs left to right. Changing either breaks the equality.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* lookbackTotal must stay kstext_lookback() of the same parameters. */
  lookbackSignal = maLookbackPositional(optInSignalPeriod, (optInSignalMAType as MAType), core);
  lookbackMA1 = maLookbackPositional(optInMA1Period, (optInROCMAType as MAType), core);
  lookbackMA2 = maLookbackPositional(optInMA2Period, (optInROCMAType as MAType), core);
  lookbackMA3 = maLookbackPositional(optInMA3Period, (optInROCMAType as MAType), core);
  lookbackMA4 = maLookbackPositional(optInMA4Period, (optInROCMAType as MAType), core);
  lookbackTotal = optInROC1Period + lookbackMA1;
  tempInteger = optInROC2Period + lookbackMA2;
  if (tempInteger > lookbackTotal) {
    lookbackTotal = tempInteger;
  }
  tempInteger = optInROC3Period + lookbackMA3;
  if (tempInteger > lookbackTotal) {
    lookbackTotal = tempInteger;
  }
  tempInteger = optInROC4Period + lookbackMA4;
  if (tempInteger > lookbackTotal) {
    lookbackTotal = tempInteger;
  }
  lookbackTotal += lookbackSignal;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sigStart = startIdx - lookbackSignal;
  /* Both buffers are sized by the longest leg average: a rate of change
   * starts its average's lookback before sigStart.
   */
  lookbackMA = lookbackMA1;
  if (lookbackMA2 > lookbackMA) {
    lookbackMA = lookbackMA2;
  }
  if (lookbackMA3 > lookbackMA) {
    lookbackMA = lookbackMA3;
  }
  if (lookbackMA4 > lookbackMA) {
    lookbackMA = lookbackMA4;
  }
  /* The first-bar seed: each rate of change starts on its first bar, so
   * each leg average seeds there and is entered at sigStart.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    rocStart1 = optInROC1Period;
    rocStart2 = optInROC2Period;
    rocStart3 = optInROC3Period;
    rocStart4 = optInROC4Period;
    tempInteger = endIdx + 1;
  } else {
    rocStart1 = sigStart - lookbackMA1;
    rocStart2 = sigStart - lookbackMA2;
    rocStart3 = sigStart - lookbackMA3;
    rocStart4 = sigStart - lookbackMA4;
    tempInteger = endIdx - sigStart + 1 + lookbackMA;
  }
  kstBuffer = new Float64Array(tempInteger);
  tempBuffer = new Float64Array(tempInteger);
  const sub0 = rocOpenAndFillInternal(core, inReal, rocStart1, optInROC1Period, tempBegIdx, rocNb, kstBuffer);
  const sub1 = maOpenInternal(core, kstBuffer.slice(0, (rocNb.value - 1) + 1), sigStart - rocStart1, optInMA1Period, (optInROCMAType as MAType));
  const _xr2 = maPositional(sigStart - rocStart1, rocNb.value - 1, kstBuffer, optInMA1Period, (optInROCMAType as MAType), kstBuffer, core);
  tempBegIdx.value = _xr2.begIdx;
  kstNb.value = _xr2.count;
  const sub2 = rocOpenAndFillInternal(core, inReal, rocStart2, optInROC2Period, tempBegIdx, rocNb, tempBuffer);
  const sub3 = maOpenInternal(core, tempBuffer.slice(0, (rocNb.value - 1) + 1), sigStart - rocStart2, optInMA2Period, (optInROCMAType as MAType));
  const _xr3 = maPositional(sigStart - rocStart2, rocNb.value - 1, tempBuffer, optInMA2Period, (optInROCMAType as MAType), tempBuffer, core);
  tempBegIdx.value = _xr3.begIdx;
  legNb.value = _xr3.count;
  lagNb0 = legNb.value;
  if (kstNb.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb0 - kstNb.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < kstNb.value; i += 1) {
    kstBuffer[i] = kstBuffer[i] + 2.0 * tempBuffer[i];
  }
  const sub4 = rocOpenAndFillInternal(core, inReal, rocStart3, optInROC3Period, tempBegIdx, rocNb, tempBuffer);
  const sub5 = maOpenInternal(core, tempBuffer.slice(0, (rocNb.value - 1) + 1), sigStart - rocStart3, optInMA3Period, (optInROCMAType as MAType));
  const _xr4 = maPositional(sigStart - rocStart3, rocNb.value - 1, tempBuffer, optInMA3Period, (optInROCMAType as MAType), tempBuffer, core);
  tempBegIdx.value = _xr4.begIdx;
  legNb.value = _xr4.count;
  lagNb1 = legNb.value;
  if (kstNb.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb1 - kstNb.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < kstNb.value; i += 1) {
    {
      const _a: number = 3.0, _b: number = tempBuffer[i], _c: number = kstBuffer[i];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      kstBuffer[i] = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  const sub6 = rocOpenAndFillInternal(core, inReal, rocStart4, optInROC4Period, tempBegIdx, rocNb, tempBuffer);
  const sub7 = maOpenInternal(core, tempBuffer.slice(0, (rocNb.value - 1) + 1), sigStart - rocStart4, optInMA4Period, (optInROCMAType as MAType));
  const _xr6 = maPositional(sigStart - rocStart4, rocNb.value - 1, tempBuffer, optInMA4Period, (optInROCMAType as MAType), tempBuffer, core);
  tempBegIdx.value = _xr6.begIdx;
  legNb.value = _xr6.count;
  lagNb2 = legNb.value;
  lagNb3 = kstNb.value;
  if (kstNb.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb2 - kstNb.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < kstNb.value; i += 1) {
    kstBuffer[i] = kstBuffer[i] + 4.0 * tempBuffer[i];
  }
  /* Every read of inReal is done: an output may alias it. */
  lagNb4 = endIdx - startIdx + 1;
  if (endIdx - startIdx < 0) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb3 - lookbackSignal - (endIdx - startIdx + 1) !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  sc_outKST.set(kstBuffer.subarray(lookbackSignal, lookbackSignal + (endIdx - startIdx + 1)), 0);
  const sub8 = maOpenAndFillInternal(core, kstBuffer.slice(0, (kstNb.value - 1) + 1), 0, optInSignalPeriod, (optInSignalMAType as MAType), tempBegIdx, sigNb, sc_outKSTSignal);
  outBegIdx.value = startIdx;
  outNBElement.value = sigNb.value;
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb4 - outNBElement.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInROC1Period = optInROC1Period;
  sp.optInROC2Period = optInROC2Period;
  sp.optInROC3Period = optInROC3Period;
  sp.optInROC4Period = optInROC4Period;
  sp.optInMA1Period = optInMA1Period;
  sp.optInMA2Period = optInMA2Period;
  sp.optInMA3Period = optInMA3Period;
  sp.optInMA4Period = optInMA4Period;
  sp.optInSignalPeriod = optInSignalPeriod;
  sp.optInROCMAType = optInROCMAType;
  sp.optInSignalMAType = optInSignalMAType;
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.sub2 = sub2;
  sp.sub3 = sub3;
  sp.sub4 = sub4;
  sp.sub5 = sub5;
  sp.sub6 = sub6;
  sp.sub7 = sub7;
  sp.sub8 = sub8;
  sp.cur_outKST = sc_outKST[outNBElement.value - 1];
  sp.cur_outKSTSignal = sc_outKSTSignal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function kstextOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: number,
  optInSignalMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
): KstextStream {
  const sp = KstextStream.of(core);
  const retCode = kstextOpenImpl(sp, inReal, startIdx, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, outBegIdx, outNBElement, outKST, outKSTSignal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KSTEXT openAndFill', inReal.length, startIdx, kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType as MAType, optInSignalMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType as MAType, optInSignalMAType as MAType, core) < 0) {
    throw rejectedParams('KSTEXT openAndFill', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType);
  }
  throw streamFailure('KSTEXT openAndFill', retCode);
}

/** @internal */
export function kstextOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: number,
  optInSignalMAType: number,
): KstextStream {
  const sp = KstextStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outKST = new Float64Array(1);
  const sink_outKSTSignal = new Float64Array(1);
  const retCode = kstextOpenImpl(sp, inReal, startIdx, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, outBegIdx, outNBElement, sink_outKST, sink_outKSTSignal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KSTEXT open', inReal.length, startIdx, kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType as MAType, optInSignalMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType as MAType, optInSignalMAType as MAType, core) < 0) {
    throw rejectedParams('KSTEXT open', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType);
  }
  throw streamFailure('KSTEXT open', retCode);
}

/** @internal */
export function kstextOpenPositional(
  inReal: ArrayLike<number>,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): KstextStream {
  optInROC1Period = requireInt32('KSTEXT open', 'roc1Period', optInROC1Period);
  optInROC2Period = requireInt32('KSTEXT open', 'roc2Period', optInROC2Period);
  optInROC3Period = requireInt32('KSTEXT open', 'roc3Period', optInROC3Period);
  optInROC4Period = requireInt32('KSTEXT open', 'roc4Period', optInROC4Period);
  optInMA1Period = requireInt32('KSTEXT open', 'ma1Period', optInMA1Period);
  optInMA2Period = requireInt32('KSTEXT open', 'ma2Period', optInMA2Period);
  optInMA3Period = requireInt32('KSTEXT open', 'ma3Period', optInMA3Period);
  optInMA4Period = requireInt32('KSTEXT open', 'ma4Period', optInMA4Period);
  optInSignalPeriod = requireInt32('KSTEXT open', 'signalPeriod', optInSignalPeriod);
  optInROCMAType = requireInt32('KSTEXT open', 'rocMaType', optInROCMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  optInSignalMAType = requireInt32('KSTEXT open', 'signalMaType', optInSignalMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('KSTEXT open', 'real', inReal);
  requireHistory('KSTEXT open', 'real', inReal.length);
  return kstextOpenInternal(core, float64(inReal), 0, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType);
}

/** @internal */
export function kstextOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
  core: Core = Core.DEFAULT,
): KstextStream {
  optInROC1Period = requireInt32('KSTEXT openAndFill', 'roc1Period', optInROC1Period);
  optInROC2Period = requireInt32('KSTEXT openAndFill', 'roc2Period', optInROC2Period);
  optInROC3Period = requireInt32('KSTEXT openAndFill', 'roc3Period', optInROC3Period);
  optInROC4Period = requireInt32('KSTEXT openAndFill', 'roc4Period', optInROC4Period);
  optInMA1Period = requireInt32('KSTEXT openAndFill', 'ma1Period', optInMA1Period);
  optInMA2Period = requireInt32('KSTEXT openAndFill', 'ma2Period', optInMA2Period);
  optInMA3Period = requireInt32('KSTEXT openAndFill', 'ma3Period', optInMA3Period);
  optInMA4Period = requireInt32('KSTEXT openAndFill', 'ma4Period', optInMA4Period);
  optInSignalPeriod = requireInt32('KSTEXT openAndFill', 'signalPeriod', optInSignalPeriod);
  optInROCMAType = requireInt32('KSTEXT openAndFill', 'rocMaType', optInROCMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  optInSignalMAType = requireInt32('KSTEXT openAndFill', 'signalMaType', optInSignalMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('KSTEXT openAndFill', 'real', inReal);
  requireHistory('KSTEXT openAndFill', 'real', inReal.length);
  const guardLookback = kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType as MAType, optInSignalMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('KSTEXT openAndFill', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType);
  }
  const guardOutLen = openFillCount('KSTEXT openAndFill', inReal.length, guardLookback);
  requireOutput('KSTEXT openAndFill', 'outKst', outKST, guardOutLen, Float64Array);
  requireOutput('KSTEXT openAndFill', 'outKstSignal', outKSTSignal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outKST.buffer === inRealF64.buffer && outKST.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('KSTEXT openAndFill', 'outKst', 'real');
  }
  if (outKSTSignal.buffer === inRealF64.buffer && outKSTSignal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('KSTEXT openAndFill', 'outKstSignal', 'real');
  }
  if (outKST.buffer === outKSTSignal.buffer && outKST.byteOffset === outKSTSignal.byteOffset) {
    throw sharedMemory('KSTEXT openAndFill', 'outKst', 'outKstSignal');
  }
  if (guardOutLen > 0 && overlaps(outKST, inRealF64)) {
    throw sharedMemory('KSTEXT openAndFill', 'outKst', 'real');
  }
  if (guardOutLen > 0 && overlaps(outKSTSignal, inRealF64)) {
    throw sharedMemory('KSTEXT openAndFill', 'outKstSignal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outKST, outKSTSignal)) {
    throw sharedMemory('KSTEXT openAndFill', 'outKst', 'outKstSignal');
  }
  return kstextOpenAndFillInternal(core, inRealF64, 0, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, new MInteger(), new MInteger(), outKST, outKSTSignal);
}

/**
 * Opens a live KSTEXT stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link kstext} there.
 *
 * @param real - Warm-up history. Source price series (canonically the close)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KstextOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kstextLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { MAType, kstextOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = kstextOpen(series, {
 *   roc1Period: 10,
 *   roc2Period: 15,
 *   roc3Period: 20,
 *   roc4Period: 30,
 *   ma1Period: 10,
 *   ma2Period: 10,
 *   ma3Period: 10,
 *   ma4Period: 15,
 *   signalPeriod: 9,
 *   rocMaType: MAType.SMA,
 *   signalMaType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function kstextOpen(real: ArrayLike<number>, options?: KstextOptions): KstextStream {
  const o = kstextOptionsOf('KSTEXT open', options);
  const optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  const optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  const optInROC3Period = orDefault(o.roc3Period, Core.INTEGER_DEFAULT);
  const optInROC4Period = orDefault(o.roc4Period, Core.INTEGER_DEFAULT);
  const optInMA1Period = orDefault(o.ma1Period, Core.INTEGER_DEFAULT);
  const optInMA2Period = orDefault(o.ma2Period, Core.INTEGER_DEFAULT);
  const optInMA3Period = orDefault(o.ma3Period, Core.INTEGER_DEFAULT);
  const optInMA4Period = orDefault(o.ma4Period, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const optInROCMAType = orDefault(o.rocMaType, Core.INTEGER_DEFAULT);
  const optInSignalMAType = orDefault(o.signalMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('KSTEXT open', o.core);
  return kstextOpenPositional(real, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, core);
}

/**
 * {@link kstextOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link kstext}.
 *
 * @param real - Warm-up history. Source price series (canonically the close)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link KstextOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link kstext} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kstextLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, kstextOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outKst,
 *   outKstSignal,
 * } = kstextOpenAndFill(series, {
 *   roc1Period: 10,
 *   roc2Period: 15,
 *   roc3Period: 20,
 *   roc4Period: 30,
 *   ma1Period: 10,
 *   ma2Period: 10,
 *   ma3Period: 10,
 *   ma4Period: 15,
 *   signalPeriod: 9,
 *   rocMaType: MAType.SMA,
 *   signalMaType: MAType.SMA,
 * });
 * // outKst[k] is the value at bar begIdx + k
 * ```
 */
export function kstextOpenAndFill(real: ArrayLike<number>, options?: KstextOptions): KstextResult & { stream: KstextStream } {
  const o = kstextOptionsOf('KSTEXT openAndFill', options);
  const optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  const optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  const optInROC3Period = orDefault(o.roc3Period, Core.INTEGER_DEFAULT);
  const optInROC4Period = orDefault(o.roc4Period, Core.INTEGER_DEFAULT);
  const optInMA1Period = orDefault(o.ma1Period, Core.INTEGER_DEFAULT);
  const optInMA2Period = orDefault(o.ma2Period, Core.INTEGER_DEFAULT);
  const optInMA3Period = orDefault(o.ma3Period, Core.INTEGER_DEFAULT);
  const optInMA4Period = orDefault(o.ma4Period, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const optInROCMAType = orDefault(o.rocMaType, Core.INTEGER_DEFAULT);
  const optInSignalMAType = orDefault(o.signalMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('KSTEXT openAndFill', o.core);
  const capacity = fillCapacity(kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, core), real);
  const outKST = o.outKst === undefined ? new Float64Array(capacity) : o.outKst;
  const outKSTSignal = o.outKstSignal === undefined ? new Float64Array(capacity) : o.outKstSignal;
  const stream = kstextOpenAndFillPositional(real, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, outKST, outKSTSignal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outKst: range.count === outKST.length ? outKST : outKST.subarray(0, range.count), outKstSignal: range.count === outKSTSignal.length ? outKSTSignal : outKSTSignal.subarray(0, range.count) };
}
