// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import { PARAM_RANGES, doscLookbackPositional, doscOptionsOf } from '../shared/dosc.ts';
import type { DoscOptions, DoscResult } from '../shared/dosc.ts';
import type { dosc } from '../batch/dosc.ts';

/**** Streaming API *****/

/* Using dosc_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live DOSC stream: one value per closed bar, bit-identical to {@link dosc} over
 * the same series. Open it with {@link doscOpen} or {@link doscOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dosc](https://ta-lib.org/functions/dosc).
 */
export class DoscStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInFirstPeriod: number = 0;
  /** @internal */
  optInSecondPeriod: number = 0;
  /** @internal */
  optInSignalPeriod: number = 0;
  /** @internal */
  k1: number = 0;
  /** @internal */
  beta1: number = 0;
  /** @internal */
  k2: number = 0;
  /** @internal */
  beta2: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  prevGain: number = 0;
  /** @internal */
  prevLoss: number = 0;
  /** @internal */
  prevValue: number = 0;
  /** @internal */
  ema1: number = 0;
  /** @internal */
  ema2: number = 0;
  /** @internal */
  sumSignal: number = 0;
  /** @internal */
  trailingDS: number = 0;
  /** @internal */
  dsBuffer_Idx: number = 0;
  /** @internal */
  maxIdx_dsBuffer: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  cb_dsBuffer: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: the step
  // to it lands on a re-sum, or it is the ceiling.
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
  static of(core: Core): DoscStream {
    return new DoscStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link dosc} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('DOSC advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
    this.advancedCount++;
    if (this.outRangeBegIdx + this.nextEvent <= Core.INDEX_MAX) {
      this.nextEvent++;
    }
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input series, usually the close.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeCount >= this.nextEvent) {
      return +doscUpdateEvent(this, real);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DOSC update', 'real');
    }
    doscStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input series, usually the close.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DOSC peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let gainDelta = 0;
    let tempValue1 = 0;
    let tempValue2 = 0;
    let rsiValue = 0;
    let signalSum = 0;
    let cur_outReal = 0;
    let ema1 = sp.ema1;
    let ema2 = sp.ema2;
    let prevGain = sp.prevGain;
    let prevLoss = sp.prevLoss;
    let prevValue = sp.prevValue;
    let sumSignal = sp.sumSignal;
    tempValue1 = inReal;
    tempValue2 = tempValue1 - prevValue;
    prevLoss *= (sp.optInTimePeriod - 1);
    prevGain *= (sp.optInTimePeriod - 1);
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
    prevLoss *= sp.invPeriod;
    prevGain *= sp.invPeriod;
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      rsiValue = 100.0 * (prevGain / tempValue1);
    } else {
      rsiValue = 50.0;
    }
    ema1 = fma(sp.beta1, ema1, sp.k1 * rsiValue);
    ema2 = fma(sp.beta2, ema2, sp.k2 * ema1);
    signalSum = sumSignal + (ema2 - sp.trailingDS);
    cur_outReal = ema2 - signalSum / sp.optInSignalPeriod;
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
  clone(): DoscStream {
    const c = new DoscStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInFirstPeriod = this.optInFirstPeriod;
    c.optInSecondPeriod = this.optInSecondPeriod;
    c.optInSignalPeriod = this.optInSignalPeriod;
    c.k1 = this.k1;
    c.beta1 = this.beta1;
    c.k2 = this.k2;
    c.beta2 = this.beta2;
    c.invPeriod = this.invPeriod;
    c.prevGain = this.prevGain;
    c.prevLoss = this.prevLoss;
    c.prevValue = this.prevValue;
    c.ema1 = this.ema1;
    c.ema2 = this.ema2;
    c.sumSignal = this.sumSignal;
    c.trailingDS = this.trailingDS;
    c.dsBuffer_Idx = this.dsBuffer_Idx;
    c.maxIdx_dsBuffer = this.maxIdx_dsBuffer;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
    c.cb_dsBuffer = this.cb_dsBuffer.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function doscRunEvents(sp: DoscStream): void {
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((sp.outRangeCount - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    sp.sumSignal = doscRefresh(sp);
  }
  const next = sp.outRangeCount + ((sp.advancedCount - sp.outRangeCount - 1) & sp.resumIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
}

function doscUpdateEvent(sp: DoscStream, real: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('DOSC update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('DOSC update', 'real');
  }
  doscStepImpl(sp, real);
  sp.outRangeCount++;
  doscRunEvents(sp);
  return sp.cur_outReal;
}

function doscRefresh(sp: DoscStream): number {
  let tempValue1 = 0;
  let i = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  t0 = sp.cb_dsBuffer[sp.dsBuffer_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  i = sp.dsBuffer_Idx + 1;
  while (i + 3 < sp.optInSignalPeriod) {
    t1 += sp.cb_dsBuffer[i];
    t2 += sp.cb_dsBuffer[i + 1];
    t3 += sp.cb_dsBuffer[i + 2];
    t0 += sp.cb_dsBuffer[i + 3];
    i += 4;
  }
  if (i < sp.optInSignalPeriod) {
    t1 += sp.cb_dsBuffer[i];
  }
  if (i + 1 < sp.optInSignalPeriod) {
    t2 += sp.cb_dsBuffer[i + 1];
  }
  if (i + 2 < sp.optInSignalPeriod) {
    t3 += sp.cb_dsBuffer[i + 2];
  }
  for (i = (sp.optInSignalPeriod - sp.dsBuffer_Idx) & 3; i > 0; i -= 1) {
    tempValue1 = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempValue1;
  }
  i = 0;
  while (i + 3 < sp.dsBuffer_Idx) {
    t0 += sp.cb_dsBuffer[i];
    t1 += sp.cb_dsBuffer[i + 1];
    t2 += sp.cb_dsBuffer[i + 2];
    t3 += sp.cb_dsBuffer[i + 3];
    i += 4;
  }
  if (i < sp.dsBuffer_Idx) {
    t0 += sp.cb_dsBuffer[i];
  }
  if (i + 1 < sp.dsBuffer_Idx) {
    t1 += sp.cb_dsBuffer[i + 1];
  }
  if (i + 2 < sp.dsBuffer_Idx) {
    t2 += sp.cb_dsBuffer[i + 2];
  }
  for (i = sp.dsBuffer_Idx & 3; i > 0; i -= 1) {
    tempValue1 = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempValue1;
  }
  return t0 + t1 + (t2 + t3);
}

function doscStepImpl(sp: DoscStream, inReal: number): void {
  let gainDelta = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
  let rsiValue = 0;
  let signalSum = 0;
  tempValue1 = inReal;
  tempValue2 = tempValue1 - sp.prevValue;
  sp.prevValue = tempValue1;
  sp.prevLoss *= (sp.optInTimePeriod - 1);
  sp.prevGain *= (sp.optInTimePeriod - 1);
  gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
  sp.prevGain += gainDelta;
  sp.prevLoss += gainDelta - tempValue2;
  sp.prevLoss *= sp.invPeriod;
  sp.prevGain *= sp.invPeriod;
  tempValue1 = sp.prevGain + sp.prevLoss;
  if (tempValue1 >= 2.2250738585072014e-308) {
    rsiValue = 100.0 * (sp.prevGain / tempValue1);
  } else {
    rsiValue = 50.0;
  }
  sp.ema1 = fma(sp.beta1, sp.ema1, sp.k1 * rsiValue);
  sp.ema2 = fma(sp.beta2, sp.ema2, sp.k2 * sp.ema1);
  sp.cb_dsBuffer[sp.dsBuffer_Idx] = sp.ema2;
  signalSum = sp.sumSignal + (sp.ema2 - sp.trailingDS);
  sp.sumSignal = signalSum;
  sp.cur_outReal = sp.ema2 - signalSum / sp.optInSignalPeriod;
  sp.dsBuffer_Idx = sp.dsBuffer_Idx + 1;
  if (sp.dsBuffer_Idx > sp.maxIdx_dsBuffer) {
    sp.dsBuffer_Idx = 0;
  }
  sp.trailingDS = sp.cb_dsBuffer[sp.dsBuffer_Idx];
}

function doscOpenImpl(
  sp: DoscStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let k1 = 0;
  let beta1 = 0;
  let k2 = 0;
  let beta2 = 0;
  let invPeriod = 0;
  let prevGain = 0;
  let prevLoss = 0;
  let prevValue = 0;
  let gainDelta = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
  let rsiValue = 0;
  let ema1 = 0;
  let ema2 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let sumSignal = 0;
  let signalSum = 0;
  let trailingDS = 0;
  let lookbackTotal = 0;
  let lookbackRSI = 0;
  let lookbackEMA1 = 0;
  let lookbackEMA2 = 0;
  let skipRSI = 0;
  let today = 0;
  let i = 0;
  let outIdx = 0;
  let rsiBar = 0;
  let nRsi = 0;
  let n1 = 0;
  let n2 = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let dsBuffer!: Float64Array;
  let dsBuffer_Idx = 0;
  let maxIdx_dsBuffer = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFirstPeriod === Core.INTEGER_DEFAULT) {
    optInFirstPeriod = 5;
  } else if (optInFirstPeriod < 2 || optInFirstPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSecondPeriod === Core.INTEGER_DEFAULT) {
    optInSecondPeriod = 3;
  } else if (optInSecondPeriod < 2 || optInSecondPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  dsBuffer = new Float64Array(optInSignalPeriod);
  maxIdx_dsBuffer = optInSignalPeriod - 1;
  dsBuffer_Idx = 0;
  lookbackRSI = rsiLookbackPositional(optInTimePeriod, core);
  lookbackEMA1 = emaLookbackPositional(optInFirstPeriod, core);
  lookbackEMA2 = emaLookbackPositional(optInSecondPeriod, core);
  skipRSI = lookbackRSI - optInTimePeriod;
  beta1 = (optInFirstPeriod - 1) / (optInFirstPeriod + 1);
  k1 = 1.0 - beta1;
  if (beta1 < 0.5) {
    beta1 = 1.0 - k1;
  }
  beta2 = (optInSecondPeriod - 1) / (optInSecondPeriod + 1);
  k2 = 1.0 - beta2;
  if (beta2 < 0.5) {
    beta2 = 1.0 - k2;
  }
  ema1 = 0.0;
  ema2 = 0.0;
  sum1 = 0.0;
  sum2 = 0.0;
  sumSignal = 0.0;
  nRsi = 0;
  invPeriod = 1.0 / optInTimePeriod;
  today = startIdx - lookbackTotal;
  rsiBar = today + optInTimePeriod;
  prevValue = inReal[today];
  prevGain = 0.0;
  prevLoss = 0.0;
  today = today + 1;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    tempValue1 = inReal[today];
    today = today + 1;
    tempValue2 = tempValue1 - prevValue;
    prevValue = tempValue1;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
  }
  prevLoss *= invPeriod;
  prevGain *= invPeriod;
  tempValue1 = prevGain + prevLoss;
  if (tempValue1 >= 2.2250738585072014e-308) {
    rsiValue = 100.0 * (prevGain / tempValue1);
  } else {
    rsiValue = 50.0;
  }
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    while (rsiBar < startIdx) {
      if (nRsi >= skipRSI) {
        n1 = nRsi - skipRSI;
        if (n1 === 0) {
          ema1 = rsiValue;
        } else {
          {
            const _a: number = beta1, _b: number = ema1, _c: number = k1 * rsiValue;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            ema1 = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
        if (n1 >= lookbackEMA1) {
          n2 = n1 - lookbackEMA1;
          if (n2 === 0) {
            ema2 = ema1;
          } else {
            {
              const _a: number = beta2, _b: number = ema2, _c: number = k2 * ema1;
              const _p = _a * _b;
              let _t = 134217729 * _a;
              const _ah = _t - (_t - _a), _al = _a - _ah;
              _t = 134217729 * _b;
              const _bh = _t - (_t - _b), _bl = _b - _bh;
              const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
              const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
              const _v = _tl + _pl, _v2 = _v + _v;
              const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
              ema2 = _w && (_pl === 0 || _v === 0) ? _th
                : _w && _v2 !== (_th + _v2) - _th ? _th + _v
                : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
            }
          }
          if (n2 >= lookbackEMA2) {
            dsBuffer[dsBuffer_Idx] = ema2;
            sumSignal = sumSignal + ema2;
            dsBuffer_Idx++;
            if (dsBuffer_Idx > maxIdx_dsBuffer) {
              dsBuffer_Idx = 0;
            }
          }
        }
      }
      nRsi = nRsi + 1;
      tempValue1 = inReal[today];
      today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      prevValue = tempValue1;
      prevLoss *= (optInTimePeriod - 1);
      prevGain *= (optInTimePeriod - 1);
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      tempValue1 = prevGain + prevLoss;
      if (tempValue1 >= 2.2250738585072014e-308) {
        rsiValue = 100.0 * (prevGain / tempValue1);
      } else {
        rsiValue = 50.0;
      }
      rsiBar = rsiBar + 1;
    }
  } else {
    while (rsiBar < startIdx) {
      if (nRsi >= skipRSI) {
        n1 = nRsi - skipRSI;
        if (n1 < optInFirstPeriod) {
          sum1 = sum1 + rsiValue;
          if (n1 === optInFirstPeriod - 1) {
            ema1 = sum1 / optInFirstPeriod;
          }
        } else {
          {
            const _a: number = beta1, _b: number = ema1, _c: number = k1 * rsiValue;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            ema1 = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
        if (n1 >= lookbackEMA1) {
          n2 = n1 - lookbackEMA1;
          if (n2 < optInSecondPeriod) {
            sum2 = sum2 + ema1;
            if (n2 === optInSecondPeriod - 1) {
              ema2 = sum2 / optInSecondPeriod;
            }
          } else {
            {
              const _a: number = beta2, _b: number = ema2, _c: number = k2 * ema1;
              const _p = _a * _b;
              let _t = 134217729 * _a;
              const _ah = _t - (_t - _a), _al = _a - _ah;
              _t = 134217729 * _b;
              const _bh = _t - (_t - _b), _bl = _b - _bh;
              const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
              const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
              const _v = _tl + _pl, _v2 = _v + _v;
              const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
              ema2 = _w && (_pl === 0 || _v === 0) ? _th
                : _w && _v2 !== (_th + _v2) - _th ? _th + _v
                : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
            }
          }
          if (n2 >= lookbackEMA2) {
            dsBuffer[dsBuffer_Idx] = ema2;
            sumSignal = sumSignal + ema2;
            dsBuffer_Idx++;
            if (dsBuffer_Idx > maxIdx_dsBuffer) {
              dsBuffer_Idx = 0;
            }
          }
        }
      }
      nRsi = nRsi + 1;
      tempValue1 = inReal[today];
      today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      prevValue = tempValue1;
      prevLoss *= (optInTimePeriod - 1);
      prevGain *= (optInTimePeriod - 1);
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      tempValue1 = prevGain + prevLoss;
      if (tempValue1 >= 2.2250738585072014e-308) {
        rsiValue = 100.0 * (prevGain / tempValue1);
      } else {
        rsiValue = 50.0;
      }
      rsiBar = rsiBar + 1;
    }
  }
  ema1 = fma(beta1, ema1, k1 * rsiValue);
  ema2 = fma(beta2, ema2, k2 * ema1);
  dsBuffer[dsBuffer_Idx] = ema2;
  sumSignal = sumSignal + ema2;
  outReal[((0 * outStride) | 0)] = ema2 - sumSignal / optInSignalPeriod;
  outIdx = 1;
  dsBuffer_Idx++;
  if (dsBuffer_Idx > maxIdx_dsBuffer) {
    dsBuffer_Idx = 0;
  }
  trailingDS = dsBuffer[dsBuffer_Idx];
  resumInterval = 4096;
  while (resumInterval < ((32 * optInSignalPeriod) | 0)) {
    resumInterval <<= 1;
  }
  barsUntilResum = resumInterval;
  while (today <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      t0 = dsBuffer[dsBuffer_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      i = dsBuffer_Idx + 1;
      while (i + 3 < optInSignalPeriod) {
        t1 += dsBuffer[i];
        t2 += dsBuffer[i + 1];
        t3 += dsBuffer[i + 2];
        t0 += dsBuffer[i + 3];
        i += 4;
      }
      if (i < optInSignalPeriod) {
        t1 += dsBuffer[i];
      }
      if (i + 1 < optInSignalPeriod) {
        t2 += dsBuffer[i + 1];
      }
      if (i + 2 < optInSignalPeriod) {
        t3 += dsBuffer[i + 2];
      }
      for (i = (optInSignalPeriod - dsBuffer_Idx) & 3; i > 0; i -= 1) {
        tempValue1 = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempValue1;
      }
      i = 0;
      while (i + 3 < dsBuffer_Idx) {
        t0 += dsBuffer[i];
        t1 += dsBuffer[i + 1];
        t2 += dsBuffer[i + 2];
        t3 += dsBuffer[i + 3];
        i += 4;
      }
      if (i < dsBuffer_Idx) {
        t0 += dsBuffer[i];
      }
      if (i + 1 < dsBuffer_Idx) {
        t1 += dsBuffer[i + 1];
      }
      if (i + 2 < dsBuffer_Idx) {
        t2 += dsBuffer[i + 2];
      }
      for (i = dsBuffer_Idx & 3; i > 0; i -= 1) {
        tempValue1 = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempValue1;
      }
      sumSignal = t0 + t1 + (t2 + t3);
    }
    tempValue1 = inReal[today];
    today = today + 1;
    tempValue2 = tempValue1 - prevValue;
    prevValue = tempValue1;
    prevLoss *= (optInTimePeriod - 1);
    prevGain *= (optInTimePeriod - 1);
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
    prevLoss *= invPeriod;
    prevGain *= invPeriod;
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      rsiValue = 100.0 * (prevGain / tempValue1);
    } else {
      rsiValue = 50.0;
    }
    {
      const _a: number = beta1, _b: number = ema1, _c: number = k1 * rsiValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      ema1 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = beta2, _b: number = ema2, _c: number = k2 * ema1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      ema2 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    dsBuffer[dsBuffer_Idx] = ema2;
    signalSum = sumSignal + (ema2 - trailingDS);
    sumSignal = signalSum;
    outReal[((outIdx * outStride) | 0)] = ema2 - signalSum / optInSignalPeriod;
    outIdx = outIdx + 1;
    dsBuffer_Idx++;
    if (dsBuffer_Idx > maxIdx_dsBuffer) {
      dsBuffer_Idx = 0;
    }
    trailingDS = dsBuffer[dsBuffer_Idx];
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_dsBuffer = maxIdx_dsBuffer + 1;
  if (capCb_dsBuffer > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInFirstPeriod = optInFirstPeriod;
  sp.optInSecondPeriod = optInSecondPeriod;
  sp.optInSignalPeriod = optInSignalPeriod;
  sp.k1 = k1;
  sp.beta1 = beta1;
  sp.k2 = k2;
  sp.beta2 = beta2;
  sp.invPeriod = invPeriod;
  sp.prevGain = prevGain;
  sp.prevLoss = prevLoss;
  sp.prevValue = prevValue;
  sp.ema1 = ema1;
  sp.ema2 = ema2;
  sp.sumSignal = sumSignal;
  sp.trailingDS = trailingDS;
  sp.dsBuffer_Idx = dsBuffer_Idx;
  sp.maxIdx_dsBuffer = maxIdx_dsBuffer;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.cb_dsBuffer = dsBuffer;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function doscOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): DoscStream {
  const sp = DoscStream.of(core);
  const retCode = doscOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    doscRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DOSC openAndFill', inReal.length, startIdx, doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('DOSC openAndFill', PARAM_RANGES, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
  }
  throw streamFailure('DOSC openAndFill', retCode);
}

/** @internal */
export function doscOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
): DoscStream {
  const sp = DoscStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = doscOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    doscRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DOSC open', inReal.length, startIdx, doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('DOSC open', PARAM_RANGES, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
  }
  throw streamFailure('DOSC open', retCode);
}

/** @internal */
export function doscOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
  core: Core = Core.DEFAULT,
): DoscStream {
  optInTimePeriod = requireInt32('DOSC open', 'timePeriod', optInTimePeriod);
  optInFirstPeriod = requireInt32('DOSC open', 'firstPeriod', optInFirstPeriod);
  optInSecondPeriod = requireInt32('DOSC open', 'secondPeriod', optInSecondPeriod);
  optInSignalPeriod = requireInt32('DOSC open', 'signalPeriod', optInSignalPeriod);
  requireArgument('DOSC open', 'real', inReal);
  requireHistory('DOSC open', 'real', inReal.length);
  return doscOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
}

/** @internal */
export function doscOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): DoscStream {
  optInTimePeriod = requireInt32('DOSC openAndFill', 'timePeriod', optInTimePeriod);
  optInFirstPeriod = requireInt32('DOSC openAndFill', 'firstPeriod', optInFirstPeriod);
  optInSecondPeriod = requireInt32('DOSC openAndFill', 'secondPeriod', optInSecondPeriod);
  optInSignalPeriod = requireInt32('DOSC openAndFill', 'signalPeriod', optInSignalPeriod);
  requireArgument('DOSC openAndFill', 'real', inReal);
  requireHistory('DOSC openAndFill', 'real', inReal.length);
  const guardLookback = doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DOSC openAndFill', PARAM_RANGES, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
  }
  const guardOutLen = openFillCount('DOSC openAndFill', inReal.length, guardLookback);
  requireOutput('DOSC openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('DOSC openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('DOSC openAndFill', 'outReal', 'real');
  }
  return doscOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live DOSC stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link dosc} there.
 *
 * @param real - Warm-up history. Input series, usually the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DoscOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `doscLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { doscOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = doscOpen(series, {
 *   timePeriod: 14,
 *   firstPeriod: 5,
 *   secondPeriod: 3,
 *   signalPeriod: 9,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function doscOpen(real: ArrayLike<number>, options?: DoscOptions): DoscStream {
  const o = doscOptionsOf('DOSC open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInFirstPeriod = orDefault(o.firstPeriod, Core.INTEGER_DEFAULT);
  const optInSecondPeriod = orDefault(o.secondPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DOSC open', o.core);
  return doscOpenPositional(real, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core);
}

/**
 * {@link doscOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link dosc}.
 *
 * @param real - Warm-up history. Input series, usually the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DoscOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link dosc} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `doscLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { doscOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = doscOpenAndFill(series, {
 *   timePeriod: 14,
 *   firstPeriod: 5,
 *   secondPeriod: 3,
 *   signalPeriod: 9,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function doscOpenAndFill(real: ArrayLike<number>, options?: DoscOptions): DoscResult & { stream: DoscStream } {
  const o = doscOptionsOf('DOSC openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInFirstPeriod = orDefault(o.firstPeriod, Core.INTEGER_DEFAULT);
  const optInSecondPeriod = orDefault(o.secondPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DOSC openAndFill', o.core);
  const capacity = fillCapacity(doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = doscOpenAndFillPositional(real, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
