// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100626 KL,CC  Initial version (#479).
 *  101026 MF,CC  The EMA betas stay as the divide wrote them above a
 *                period of 2.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  RSI's 50 once its smoothed total decays below the smallest
 *                normal double (#633).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of the signal total (#690).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import { PARAM_RANGES, doscLookbackPositional, doscOptionsOf } from '../shared/dosc.ts';
import type { DoscOptions, DoscResult, doscLookback } from '../shared/dosc.ts';

let dosc_dsBuffer_slot: Float64Array | null = null;

/** @internal */
export function doscImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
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
  let runEndIdx = 0;
  let resumInterval = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let dsBuffer!: Float64Array;
  let dsBuffer_Idx = 0;
  let maxIdx_dsBuffer = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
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
  /* Constance Brown's "triple smoothed derivative of RSI plotted as a
   * histogram" (MTA Journal, 1994): MACD's histogram construction applied to
   * a double-smoothed RSI.
   *
   *    S1_t   = EMA(RSI(x, t), f)_t
   *    DS_t   = EMA(S1, s)_t
   *    DOSC_t = DS_t - SMA(DS, g)_t
   *
   * The output must stay bit-identical to
   * TA_RSI -> TA_EMA -> TA_EMA -> TA_SMA -> TA_SUB, so every stage keeps its
   * callee's operation order, and every stage boundary is the callee's
   * LOOKBACK, not (period-1): a warm unstable period then folds in.
   *
   * Compare the counters BEFORE subtracting them: the Rust backend renders
   * them usize, where `n = nRsi - skipRSI; if( n >= 0 )` underflows.
   */
  /* This ptr will point on a circular buffer of at least
   * "optInSignalPeriod" element.
   */
  lookbackTotal = doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core);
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
    return RetCode.SUCCESS;
  }
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSignalPeriod <= 32) {
    dsBuffer = dosc_dsBuffer_slot ?? new Float64Array(32);
    dosc_dsBuffer_slot = null;
  } else {
    dsBuffer = new Float64Array(optInSignalPeriod);
  }
  if (dsBuffer.length < optInSignalPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_dsBuffer = optInSignalPeriod - 1;
  dsBuffer_Idx = 0;
  lookbackRSI = rsiLookbackPositional(optInTimePeriod, core);
  lookbackEMA1 = emaLookbackPositional(optInFirstPeriod, core);
  lookbackEMA2 = emaLookbackPositional(optInSecondPeriod, core);
  /* The RSI values the composed chain never publishes. Derive the count
   * from the lookback, never from TA_GetUnstablePeriod: under the Auto
   * levels it is a function of the period.
   */
  skipRSI = lookbackRSI - optInTimePeriod;
  /* k and beta must sum to exactly 1.0, or a flat input drifts off its
   * level. Each subtraction is exact only from an operand in [0.5,1): at a
   * period of 2 that is k, above it beta. Above it beta stays as the divide
   * wrote it: a register last written by a subtraction costs each FMA
   * reading it one more cycle on Intel P-cores.
   */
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
  /* The first-bar seed: each EMA starts on its feeder's first value where
   * the default seeds it. The RSI keeps its own seed and window.
   */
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
    /* Warm-up. Feeds every RSI value before startIdx through the chain and
     * leaves rsiValue holding startIdx's own. Nothing is emitted here: the
     * first bar whose signal window is full is startIdx, by construction of
     * the lookback.
     */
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
  /* The first output. Every stage is past its seed here, even at periods
   * 2/2/2/2, so the store below and the one in the stable loop are
   * unconditional. Keep them so: under a guard, the managed peek frames
   * seed a dead output local.
   */
  ema1 = fma(beta1, ema1, k1 * rsiValue);
  ema2 = fma(beta2, ema2, k2 * ema1);
  dsBuffer[dsBuffer_Idx] = ema2;
  sumSignal = sumSignal + ema2;
  outReal[0] = ema2 - sumSignal / optInSignalPeriod;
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
  runEndIdx = startIdx + resumInterval - 1;
  /* Stable zone. */
  while (today <= endIdx) {
    if (runEndIdx > endIdx) {
      runEndIdx = endIdx;
    }
    while (today <= runEndIdx) {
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
      sumSignal = sumSignal + (ema2 - trailingDS);
      outReal[outIdx] = ema2 - sumSignal / optInSignalPeriod;
      outIdx = outIdx + 1;
      dsBuffer_Idx++;
      if (dsBuffer_Idx > maxIdx_dsBuffer) {
        dsBuffer_Idx = 0;
      }
      trailingDS = dsBuffer[dsBuffer_Idx];
    }
    /* sma.c's re-sum of the previous window, in its order: the ring's
     * current slot holds the oldest value.
     */
    if (today <= endIdx) {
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
      runEndIdx = today + resumInterval - 1;
    }
  }
  if (dsBuffer.length === 32) {
    dosc_dsBuffer_slot = dsBuffer;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function doscPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  optInSignalPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DOSC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DOSC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DOSC', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInFirstPeriod !== 'number' || (optInFirstPeriod | 0) !== optInFirstPeriod) {
    optInFirstPeriod = requireInt32('DOSC', 'firstPeriod', optInFirstPeriod);
  }
  if (optInFirstPeriod === 0) {
    optInFirstPeriod = 0;
  }
  if (typeof optInSecondPeriod !== 'number' || (optInSecondPeriod | 0) !== optInSecondPeriod) {
    optInSecondPeriod = requireInt32('DOSC', 'secondPeriod', optInSecondPeriod);
  }
  if (optInSecondPeriod === 0) {
    optInSecondPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('DOSC', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DOSC', startIdx, endIdx);
  }
  const guardLookback = doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DOSC', PARAM_RANGES, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('DOSC', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('DOSC', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('DOSC', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = doscImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DOSC', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Derivative Oscillator: Wilder's RSI, smoothed by two exponential averages in
 * series, with a simple average of that smoothed line subtracted from it.
 * Constance Brown's reading is that the RSI's own swings are too noisy to time
 * with, so she smooths it twice and then plots the distance from its own average
 * as a histogram — MACD's histogram construction, applied to a smoothed RSI rather
 * than to price. The result is in RSI points, centred on zero: crossings of the
 * zero line mark the turn, and the height measures how far the smoothed RSI has
 * run from its mean.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dosc](https://ta-lib.org/functions/dosc).
 *
 * **Notes**
 * - Every stage is a function TA-Lib already ships, and the output is identical,
 *   bit for bit, to `rsi` followed by two `ema` calls, a `sma` and a `sub`. That
 *   chain takes five calls and their intermediate buffers; this computes it in one
 *   pass without materialising them.
 * - Each exponential average is seeded with a simple average of its own first
 *   inputs, the same seeding TA-Lib's EMA uses, and the second seeds on what the
 *   first publishes. `CoreBuilder.unstablePeriod` on either `FuncUnstId.RSI` or
 *   `FuncUnstId.EMA` discards more of that warm-up, and the EMA setting counts
 *   twice because there are two exponential stages. Implementations seeding each
 *   stage from a single first sample differ over the transient and agree once it
 *   decays. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
 * - The degenerate reading is whatever `rsi` answers when neither a gain nor a
 *   loss has been seen since the seed. Some other implementations answer 100 there
 *   and will disagree over that stretch.
 * - The periods are independent: no ordering between the two smoothing periods is
 *   required or checked. Swapping them changes the outputs, most at the start:
 *   each average is seeded on its own inputs, and that difference decays to
 *   rounding level. A signal period of 1 would make the output identically zero,
 *   so the minimum is 2.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link doscLookback} is a success with empty outputs.
 *
 * @param real - Input series, usually the close.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DoscOptions}.
 * @returns `begIdx` and the values; see {@link DoscResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type or a buffer sharing memory
 *   with a `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { dosc } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = dosc(series, {
 *   timePeriod: 14,
 *   firstPeriod: 5,
 *   secondPeriod: 3,
 *   signalPeriod: 9,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`rsi`](https://ta-lib.org/functions/rsi)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`ac`](https://ta-lib.org/functions/ac)
 */
export function dosc(real: ArrayLike<number>, options?: DoscOptions): DoscResult {
  const o = doscOptionsOf('DOSC', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('DOSC', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInFirstPeriod = orDefault(o.firstPeriod, Core.INTEGER_DEFAULT);
  let optInSecondPeriod = orDefault(o.secondPeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DOSC', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DOSC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DOSC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DOSC', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInFirstPeriod !== 'number' || (optInFirstPeriod | 0) !== optInFirstPeriod) {
    optInFirstPeriod = requireInt32('DOSC', 'firstPeriod', optInFirstPeriod);
  }
  if (optInFirstPeriod === 0) {
    optInFirstPeriod = 0;
  }
  if (typeof optInSecondPeriod !== 'number' || (optInSecondPeriod | 0) !== optInSecondPeriod) {
    optInSecondPeriod = requireInt32('DOSC', 'secondPeriod', optInSecondPeriod);
  }
  if (optInSecondPeriod === 0) {
    optInSecondPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('DOSC', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DOSC', startIdx, endIdx);
  }
  const guardLookback = doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DOSC', PARAM_RANGES, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('DOSC', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('DOSC', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outRealArg !== undefined && inRealF64 === inReal && outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('DOSC', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = doscImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DOSC', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
