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
 *  100626 KL,CC  Initial version (#473).
 *  100726 MF,CC  Batch tier: block scan of the Fast-K window (#473).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, psoLookbackPositional, psoOptionsOf } from '../shared/pso.ts';
import type { PsoOptions, PsoResult, psoLookback } from '../shared/pso.ts';

let pso_sufHighest_slot: Float64Array | null = null;
let pso_preHighest_slot: Float64Array | null = null;
let pso_sufLowest_slot: Float64Array | null = null;
let pso_preLowest_slot: Float64Array | null = null;

/** @internal */
export function psoImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInFastK_Period: number,
  optInEMAPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sufHighest!: Float64Array;
  let preHighest!: Float64Array;
  let sufLowest!: Float64Array;
  let preLowest!: Float64Array;
  let emaK = 0;
  let emaBeta = 0;
  let highest = 0;
  let lowest = 0;
  let tmp = 0;
  let tempReal = 0;
  let fastK = 0;
  let nsk = 0;
  let ema1 = 0;
  let ema2 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let lookbackTotal = 0;
  let lookbackEMA = 0;
  let warmBars = 0;
  let today = 0;
  let i = 0;
  let m = 0;
  let blockStart = 0;
  let blockNext = 0;
  let nAvail = 0;
  let outIdx = 0;
  let nBar = 0;
  let n2 = 0;
  let nOut = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastK_Period === Core.INTEGER_DEFAULT) {
    optInFastK_Period = 8;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInEMAPeriod === Core.INTEGER_DEFAULT) {
    optInEMAPeriod = 5;
  } else if (optInEMAPeriod < 1 || optInEMAPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = psoLookbackPositional(optInFastK_Period, optInEMAPeriod, core);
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
  /* Same values as pso_ALT1 below, which carries the formula. Only the
   * Fast-K window differs: a Van Herk / Gil-Werman block scan (WILLR's,
   * issue #147), so the cost per bar does not depend on the period or on
   * the shape of the input, where the cached extremum of pso_ALT1 rescans
   * its whole window on every bar of a flat or trending stretch. Every
   * scratch array holds copies, so the output may alias an input.
   */
  emaBeta = (optInEMAPeriod - 1) / (optInEMAPeriod + 1);
  emaK = 1.0 - emaBeta;
  if (emaBeta < 0.5) {
    emaBeta = 1.0 - emaK;
  }
  lookbackEMA = emaLookbackPositional(optInEMAPeriod, core);
  warmBars = lookbackEMA + lookbackEMA;
  ema1 = 0.0;
  ema2 = 0.0;
  sum1 = 0.0;
  sum2 = 0.0;
  nBar = 0;
  today = startIdx - warmBars;
  blockStart = today - (optInFastK_Period - 1);
  outIdx = 0;
  if (optInFastK_Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period <= 30) {
    sufHighest = pso_sufHighest_slot ?? new Float64Array(30);
    pso_sufHighest_slot = null;
  } else {
    sufHighest = new Float64Array(optInFastK_Period);
  }
  if (sufHighest.length < optInFastK_Period) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period <= 30) {
    preHighest = pso_preHighest_slot ?? new Float64Array(30);
    pso_preHighest_slot = null;
  } else {
    preHighest = new Float64Array(optInFastK_Period);
  }
  if (preHighest.length < optInFastK_Period) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period <= 30) {
    sufLowest = pso_sufLowest_slot ?? new Float64Array(30);
    pso_sufLowest_slot = null;
  } else {
    sufLowest = new Float64Array(optInFastK_Period);
  }
  if (sufLowest.length < optInFastK_Period) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInFastK_Period <= 30) {
    preLowest = pso_preLowest_slot ?? new Float64Array(30);
    pso_preLowest_slot = null;
  } else {
    preLowest = new Float64Array(optInFastK_Period);
  }
  if (preLowest.length < optInFastK_Period) {
    return RetCode.INTERNAL_ERROR;
  }
  /* The first-bar seed: both passes run up to the bar before startIdx here,
   * as pso_ALT1 runs them, and the scan below enters on its recursion.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    today = optInFastK_Period - 1;
    while (today < startIdx) {
      i = today - (optInFastK_Period - 1);
      highest = inHigh[i];
      lowest = inLow[i];
      while (i < today) {
        i += 1;
        tmp = inHigh[i];
        if (tmp > highest) {
          highest = tmp;
        }
        tmp = inLow[i];
        if (tmp < lowest) {
          lowest = tmp;
        }
      }
      tempReal = highest - lowest;
      if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest)))) {
        fastK = (inClose[today] - lowest) / tempReal * 100.0;
      } else {
        fastK = 50.0;
      }
      nsk = 0.1 * (fastK - 50.0);
      if (today === optInFastK_Period - 1) {
        ema1 = nsk;
      } else {
        {
          const _a: number = emaBeta, _b: number = ema1, _c: number = emaK * nsk;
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
      if (today >= startIdx - lookbackEMA) {
        if (today === startIdx - lookbackEMA) {
          ema2 = ema1;
        } else {
          {
            const _a: number = emaBeta, _b: number = ema2, _c: number = emaK * ema1;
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
      }
      today = today + 1;
    }
    blockStart = today - (optInFastK_Period - 1);
    nBar = warmBars + 1;
  }
  while (today <= endIdx) {
    /* Suffix extrema of the block [blockStart, today]. */
    i = today;
    highest = inHigh[i];
    lowest = inLow[i];
    sufHighest[optInFastK_Period - 1] = highest;
    sufLowest[optInFastK_Period - 1] = lowest;
    while (i > blockStart) {
      i -= 1;
      tmp = inHigh[i];
      if (tmp > highest) {
        highest = tmp;
      }
      tmp = inLow[i];
      if (tmp < lowest) {
        lowest = tmp;
      }
      sufHighest[i - blockStart] = highest;
      sufLowest[i - blockStart] = lowest;
    }
    /* Prefix extrema of the next block, clamped to what remains, stored
     * one slot up: slot 0 repeats the suffix so that bar 'today', whose
     * window is the block itself, runs the same combine as the others.
     */
    blockNext = blockStart + optInFastK_Period;
    nAvail = endIdx + 1 - blockNext;
    if (nAvail > optInFastK_Period - 1) {
      nAvail = optInFastK_Period - 1;
    }
    preHighest[0] = sufHighest[0];
    preLowest[0] = sufLowest[0];
    if (nAvail > 0) {
      i = 1;
      highest = inHigh[blockNext];
      lowest = inLow[blockNext];
      preHighest[1] = highest;
      preLowest[1] = lowest;
      while (i < nAvail) {
        tmp = inHigh[blockNext + i];
        if (tmp > highest) {
          highest = tmp;
        }
        tmp = inLow[blockNext + i];
        if (tmp < lowest) {
          lowest = tmp;
        }
        preHighest[i + 1] = highest;
        preLowest[i + 1] = lowest;
        i += 1;
      }
    }
    /* The squash runs as a pass of its own over what the block wrote:
     * a call inside the loop above it would have every carried value
     * saved and restored around it on each bar.
     */
    nOut = 0;
    m = 0;
    while (m <= nAvail) {
      highest = sufHighest[m];
      if (preHighest[m] > highest) {
        highest = preHighest[m];
      }
      lowest = sufLowest[m];
      if (preLowest[m] < lowest) {
        lowest = preLowest[m];
      }
      tempReal = highest - lowest;
      if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest)))) {
        fastK = (inClose[today + m] - lowest) / tempReal * 100.0;
      } else {
        fastK = 50.0;
      }
      nsk = 0.1 * (fastK - 50.0);
      if (nBar > warmBars) {
        {
          const _a: number = emaBeta, _b: number = ema1, _c: number = emaK * nsk;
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
          const _a: number = emaBeta, _b: number = ema2, _c: number = emaK * ema1;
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
        outReal[outIdx + nOut] = 0.5 * ema2;
        nOut = nOut + 1;
      } else {
        /* The two seeds, staged as pso_ALT1 stages them. */
        if (nBar < optInEMAPeriod) {
          sum1 = sum1 + nsk;
          if (nBar === optInEMAPeriod - 1) {
            ema1 = sum1 / optInEMAPeriod;
          }
        } else {
          {
            const _a: number = emaBeta, _b: number = ema1, _c: number = emaK * nsk;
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
        if (nBar >= lookbackEMA) {
          n2 = nBar - lookbackEMA;
          if (n2 < optInEMAPeriod) {
            sum2 = sum2 + ema1;
            if (n2 === optInEMAPeriod - 1) {
              ema2 = sum2 / optInEMAPeriod;
            }
          } else {
            {
              const _a: number = emaBeta, _b: number = ema2, _c: number = emaK * ema1;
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
        }
        if (nBar === warmBars) {
          outReal[outIdx + nOut] = 0.5 * ema2;
          nOut = nOut + 1;
        }
      }
      nBar = nBar + 1;
      m += 1;
    }
    i = 0;
    while (i < nOut) {
      outReal[outIdx] = Math.tanh(outReal[outIdx]);
      outIdx = outIdx + 1;
      i += 1;
    }
    today = today + nAvail + 1;
    blockStart = blockNext;
  }
  if (sufHighest.length === 30) {
    pso_sufHighest_slot = sufHighest;
  }
  if (preHighest.length === 30) {
    pso_preHighest_slot = preHighest;
  }
  if (sufLowest.length === 30) {
    pso_sufLowest_slot = sufLowest;
  }
  if (preLowest.length === 30) {
    pso_preLowest_slot = preLowest;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function psoPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastK_Period: number,
  optInEMAPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PSO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PSO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('PSO', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInEMAPeriod !== 'number' || (optInEMAPeriod | 0) !== optInEMAPeriod) {
    optInEMAPeriod = requireInt32('PSO', 'emaPeriod', optInEMAPeriod);
  }
  if (optInEMAPeriod === 0) {
    optInEMAPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PSO', startIdx, endIdx);
  }
  const guardLookback = psoLookbackPositional(optInFastK_Period, optInEMAPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('PSO', PARAM_RANGES, optInFastK_Period, optInEMAPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('PSO', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('PSO', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('PSO', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('PSO', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('PSO', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('PSO', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('PSO', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = psoImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInEMAPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PSO', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Premier Stochastic Oscillator: a short-period Fast %K, recentred on zero and
 * rescaled, double-smoothed and then squashed into the range -1 to +1. Leibfarth's
 * reading is that the plain stochastic spends most of its life pinned at one end
 * or the other, so the extremes stop meaning anything; the two exponential passes
 * strip the bar-to-bar noise out of it, and the squash gives back a scale on which
 * the extremes are rare again. Readings beyond ±0.9 are the extremes, and ±0.2 the
 * band Leibfarth watches for the crossing back toward the middle.
 *
 * Formula and more info at
 * [ta-lib.org/functions/pso](https://ta-lib.org/functions/pso).
 *
 * **Notes**
 * - The affine step comes before the smoothing, as the author's listing spells it.
 *   Smoothing first and recentring after is the same value in real arithmetic and
 *   differs in the last bit or two in doubles.
 * - The squash is computed as `tanh(SS/2)`, which is the published quotient
 *   rewritten. The quotient form is `inf/inf` once `SS` exceeds 709.78, which a
 *   bar whose close lies outside its own high/low range can reach; `tanh`
 *   saturates at ±1 instead.
 * - A Fast-K window whose range is zero reads 50, the midpoint, so a flat market
 *   reads PSO 0 rather than the near-extreme the Fast-K convention of 0 would give
 *   it. The flatness test is the one STOCHF applies, against the window's own
 *   extremes rather than a fixed band.
 * - Each exponential pass is seeded with a simple average of its own first inputs,
 *   the same seeding TA-Lib's EMA uses, and the second pass seeds on what the
 *   first publishes. `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)` discards
 *   more of that warm-up, through both passes. Implementations seeding each pass
 *   from a single first sample differ over the transient and agree once it decays.
 *   Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
 * - Leibfarth parameterises the smoothing as the square root of a longer period,
 *   25 in his article. The length is taken here directly, as an integer, because
 *   the sources that follow the square root disagree over how to round it.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link psoLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series. `close`: Close price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link PsoOptions}.
 * @returns `begIdx` and the values; see {@link PsoResult}. Each output is a view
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
 * import { pso } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = pso({ high, low, close }, {
 *   fastKPeriod: 8,
 *   emaPeriod: 5,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 * @see [`stoch`](https://ta-lib.org/functions/stoch)
 * @see [`smi`](https://ta-lib.org/functions/smi)
 * @see [`willr`](https://ta-lib.org/functions/willr)
 */
export function pso(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: PsoOptions): PsoResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('PSO', 'prices', prices);
  }
  const o = psoOptionsOf('PSO', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('PSO', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('PSO', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('PSO', 'prices.close', prices.close);
    }
  }
  let optInFastK_Period = orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT);
  let optInEMAPeriod = orDefault(o.emaPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('PSO', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PSO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PSO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('PSO', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInEMAPeriod !== 'number' || (optInEMAPeriod | 0) !== optInEMAPeriod) {
    optInEMAPeriod = requireInt32('PSO', 'emaPeriod', optInEMAPeriod);
  }
  if (optInEMAPeriod === 0) {
    optInEMAPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PSO', startIdx, endIdx);
  }
  const guardLookback = psoLookbackPositional(optInFastK_Period, optInEMAPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('PSO', PARAM_RANGES, optInFastK_Period, optInEMAPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('PSO', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('PSO', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('PSO', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('PSO', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(0, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(1, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(2, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('PSO', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('PSO', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('PSO', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = psoImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInEMAPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PSO', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
