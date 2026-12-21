// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *  KM       Kartik Maheshwari
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  092526 MF,CC  First version (issue #449).
 *  120526 KM     Avoid input scratch copy when output is separate.
 *  120526 MF,CC  #655 the Java batch arm copies x again, which C2
 *                vectorizes. Bit-identical.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { maPositional } from '../batch/ma.ts';
import { varPositional } from '../batch/var.ts';
import { PARAM_RANGES, percentbLookbackPositional, percentbOptionsOf } from '../shared/percentb.ts';
import type { PercentbOptions, PercentbResult, percentbLookback } from '../shared/percentb.ts';

let percentb_tempMA_slot: Float64Array | null = null;
let percentb_tempX_slot: Float64Array | null = null;

/** @internal */
export function percentbImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  if (!(inReal.length + outReal.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let i = 0;
  const maBegIdx = new MInteger();
  const maNbElement = new MInteger();
  const xBegIdx = new MInteger();
  const xNbElement = new MInteger();
  let offsetMA = 0;
  let offsetX = 0;
  let middle = 0;
  let deviation = 0;
  let tempReal = 0;
  let upper = 0;
  let lower = 0;
  let den = 0;
  let tempMA!: Float64Array;
  let tempX!: Float64Array;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevUp === Core.REAL_DEFAULT) {
    optInNbDevUp = 2.0;
  } else if ((optInNbDevUp = +optInNbDevUp, !(optInNbDevUp >= Core.REAL_MIN && optInNbDevUp <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevDn === Core.REAL_DEFAULT) {
    optInNbDevDn = 2.0;
  } else if ((optInNbDevDn = +optInNbDevDn, !(optInNbDevDn >= Core.REAL_MIN && optInNbDevDn <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === MAType.SMA) {
    /* Keep the middle band's divide in the recurrence, where the running
     * sums' dependency chain hides it; the square root, the bands and the
     * quotient belong in the tile pass, where they vectorize. The tile pass
     * takes x from _x, never from inReal: when outReal is inReal, the
     * variances stored below already cover the tile's x slots.
     */
    const _mid = new Float64Array(256);
    const _x = new Float64Array(256);
    let maTotal = 0;
    let maTrailing = 0;
    let shift = 0;
    let varTotal1 = 0;
    let varTotal2 = 0;
    let meanValue1 = 0;
    let variance = 0;
    let _invPeriod = 0;
    let _tempReal = 0;
    let _peakTotal2 = 0;
    let _i = 0;
    let _j = 0;
    let _k = 0;
    let _outIdx = 0;
    let _tileBase = 0;
    let _tileEnd = 0;
    let _trailingIdx = 0;
    let _windowStart = 0;
    let _lookbackTotal = 0;
    let _barsSinceReseed = 0;
    let _resumInterval = 0;
    let _resumNext = 0;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    let t3 = 0;
    _lookbackTotal = optInTimePeriod - 1;
    if (startIdx < _lookbackTotal) {
      startIdx = _lookbackTotal;
    }
    if (startIdx > endIdx) {
      outBegIdx.value = 0;
      outNBElement.value = 0;
      return RetCode.SUCCESS;
    }
    _invPeriod = 1.0 / optInTimePeriod;
    _trailingIdx = startIdx - _lookbackTotal;
    shift = inReal[_trailingIdx];
    maTotal = 0.0;
    maTrailing = 0.0;
    varTotal1 = 0.0;
    varTotal2 = 0.0;
    for (_j = _trailingIdx; _j < startIdx; _j += 1) {
      maTotal += inReal[_j];
      _tempReal = inReal[_j] - shift;
      varTotal1 += _tempReal;
      _tempReal *= _tempReal;
      varTotal2 += _tempReal;
    }
    _i = startIdx;
    _outIdx = 0;
    _barsSinceReseed = ((32 * optInTimePeriod) | 0);
    _peakTotal2 = varTotal2;
    _resumInterval = 4096;
    while (_resumInterval < ((32 * optInTimePeriod) | 0)) {
      _resumInterval <<= 1;
    }
    _resumNext = startIdx + _resumInterval;
    do {
      if (endIdx - _i > 255) {
        _tileEnd = _i + 255;
      } else {
        _tileEnd = endIdx;
      }
      if (_tileEnd >= _resumNext) {
        _tileEnd = _resumNext - 1;
      }
      _tileBase = _outIdx;
      do {
        _x[_outIdx - _tileBase] = inReal[_i];
        maTotal += inReal[_i] - maTrailing;
        _tempReal = inReal[_i] - shift;
        varTotal1 += _tempReal;
        _tempReal *= _tempReal;
        varTotal2 += _tempReal;
        _peakTotal2 = (varTotal2 > _peakTotal2) ? varTotal2 : _peakTotal2;
        meanValue1 = varTotal1 * _invPeriod;
        variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
        _mid[_outIdx - _tileBase] = maTotal / optInTimePeriod;
        maTrailing = inReal[_trailingIdx];
        _tempReal = inReal[_trailingIdx] - shift;
        varTotal1 -= _tempReal;
        _tempReal *= _tempReal;
        varTotal2 -= _tempReal;
        _trailingIdx += 1;
        _barsSinceReseed -= 1;
        if (variance < 1e-6 * (_peakTotal2 * _invPeriod) || _barsSinceReseed <= 0) {
          _barsSinceReseed = ((32 * optInTimePeriod) | 0);
          _windowStart = _i - _lookbackTotal;
          _tempReal = 0.0;
          for (_j = _windowStart; _j <= _i; _j += 1) {
            _tempReal += inReal[_j];
          }
          shift = _tempReal * _invPeriod;
          varTotal1 = 0.0;
          varTotal2 = 0.0;
          for (_j = _windowStart; _j <= _i; _j += 1) {
            _tempReal = inReal[_j] - shift;
            varTotal1 += _tempReal;
            _tempReal *= _tempReal;
            varTotal2 += _tempReal;
          }
          meanValue1 = varTotal1 * _invPeriod;
          variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
          if (variance < 1e-6 * (varTotal2 * _invPeriod)) {
            shift = inReal[_i];
            varTotal1 = 0.0;
            varTotal2 = 0.0;
            for (_j = _windowStart; _j <= _i; _j += 1) {
              _tempReal = inReal[_j] - shift;
              varTotal1 += _tempReal;
              _tempReal *= _tempReal;
              varTotal2 += _tempReal;
            }
            meanValue1 = varTotal1 * _invPeriod;
            variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
          }
          _peakTotal2 = varTotal2;
          if (variance < 1e-12 * (varTotal2 * _invPeriod)) {
            variance = 0.0;
          }
          _tempReal = inReal[_windowStart] - shift;
          varTotal1 -= _tempReal;
          _tempReal *= _tempReal;
          varTotal2 -= _tempReal;
        }
        /* outReal may be inReal: at startIdx == optInTimePeriod-1 this
         * slot is the first one the rebuild above reads.
         */
        outReal[_outIdx] = variance;
        _outIdx += 1;
        _i += 1;
      } while (_i <= _tileEnd);
      /* Each band is rounded as TA_BBANDS rounds it and the width is taken
       * from the two rounded bands, so a zero width is the one the
       * composition over TA_BBANDS divides by.
       *
       * Store, then overwrite: gcc keeps a guarded or selected quotient
       * scalar under -ftrapping-math, and says nothing.
       */
      if (optInNbDevUp === optInNbDevDn) {
        for (_k = 0; _k < _outIdx - _tileBase; _k += 1) {
          middle = _mid[_k];
          tempReal = Math.sqrt(outReal[_tileBase + _k]) * optInNbDevUp;
          upper = middle + tempReal;
          lower = middle - tempReal;
          den = upper - lower;
          outReal[_tileBase + _k] = (_x[_k] - lower) / den;
          if (den === 0.0) {
            outReal[_tileBase + _k] = 0.5;
          }
        }
      } else {
        for (_k = 0; _k < _outIdx - _tileBase; _k += 1) {
          middle = _mid[_k];
          deviation = Math.sqrt(outReal[_tileBase + _k]);
          {
            const _a: number = deviation, _b: number = optInNbDevUp, _c: number = middle;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            upper = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
          lower = middle - deviation * optInNbDevDn;
          den = upper - lower;
          outReal[_tileBase + _k] = (_x[_k] - lower) / den;
          if (den === 0.0) {
            outReal[_tileBase + _k] = 0.5;
          }
        }
      }
      /* sma.c's re-sum of the previous window, in its order. */
      if (_i <= endIdx && _i === _resumNext) {
        t0 = maTrailing;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        _j = _trailingIdx;
        while (_j + 3 < _i) {
          t1 += inReal[_j];
          t2 += inReal[_j + 1];
          t3 += inReal[_j + 2];
          t0 += inReal[_j + 3];
          _j += 4;
        }
        if (_j < _i) {
          t1 += inReal[_j];
        }
        if (_j + 1 < _i) {
          t2 += inReal[_j + 1];
        }
        if (_j + 2 < _i) {
          t3 += inReal[_j + 2];
        }
        for (_j = optInTimePeriod & 3; _j > 0; _j -= 1) {
          _tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = _tempReal;
        }
        maTotal = t0 + t1 + (t2 + t3);
        _resumNext += _resumInterval;
      }
    } while (_i <= endIdx);
    outNBElement.value = _outIdx;
    outBegIdx.value = startIdx;
    return RetCode.SUCCESS;
  }
  if (percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if ((inReal === outReal)) {
    tempMA = scratchF64(percentb_tempMA_slot, endIdx - startIdx + 1);
    percentb_tempMA_slot = null;
    tempX = scratchF64(percentb_tempX_slot, endIdx - startIdx + 1);
    percentb_tempX_slot = null;
    /* Both before the variance: it may be written over inReal. */
    const _xr1 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempMA, core);
    maBegIdx.value = _xr1.begIdx;
    maNbElement.value = _xr1.count;
    const _xr2 = maPositional(maBegIdx.value, endIdx, inReal, 1, (optInMAType as MAType), tempX, core);
    xBegIdx.value = _xr2.begIdx;
    xNbElement.value = _xr2.count;
    /* From the moving average's begIdx, as TA_BBANDS enters its deviation:
     * the variance's shift and reseed schedule are anchored on its start.
     */
    const _xr3 = varPositional(maBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, outReal, core);
    outBegIdx.value = _xr3.begIdx;
    outNBElement.value = _xr3.count;
    offsetMA = maNbElement.value - outNBElement.value;
    offsetX = xNbElement.value - outNBElement.value;
    if (optInNbDevUp === optInNbDevDn) {
      for (i = 0; i < outNBElement.value; i += 1) {
        middle = tempMA[i + offsetMA];
        tempReal = Math.sqrt(outReal[i]) * optInNbDevUp;
        upper = middle + tempReal;
        lower = middle - tempReal;
        den = upper - lower;
        outReal[i] = (tempX[i + offsetX] - lower) / den;
        if (den === 0.0) {
          outReal[i] = 0.5;
        }
      }
    } else {
      for (i = 0; i < outNBElement.value; i += 1) {
        middle = tempMA[i + offsetMA];
        deviation = Math.sqrt(outReal[i]);
        {
          const _a: number = deviation, _b: number = optInNbDevUp, _c: number = middle;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          upper = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        lower = middle - deviation * optInNbDevDn;
        den = upper - lower;
        outReal[i] = (tempX[i + offsetX] - lower) / den;
        if (den === 0.0) {
          outReal[i] = 0.5;
        }
      }
    }
    percentb_tempMA_slot = keepScratch(percentb_tempMA_slot, tempMA);
    percentb_tempX_slot = keepScratch(percentb_tempX_slot, tempX);
    return RetCode.SUCCESS;
  }
  tempMA = scratchF64(percentb_tempMA_slot, endIdx - startIdx + 1);
  percentb_tempMA_slot = null;
  const _xr5 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempMA, core);
  maBegIdx.value = _xr5.begIdx;
  maNbElement.value = _xr5.count;
  /* From the moving average's begIdx, as TA_BBANDS enters its deviation:
   * the variance's shift and reseed schedule are anchored on its start.
   */
  const _xr6 = varPositional(maBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, outReal, core);
  outBegIdx.value = _xr6.begIdx;
  outNBElement.value = _xr6.count;
  xBegIdx.value = outBegIdx.value;
  offsetMA = maNbElement.value - outNBElement.value;
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempMA[i + offsetMA];
      tempReal = Math.sqrt(outReal[i]) * optInNbDevUp;
      upper = middle + tempReal;
      lower = middle - tempReal;
      den = upper - lower;
      outReal[i] = (inReal[xBegIdx.value + i] - lower) / den;
      if (den === 0.0) {
        outReal[i] = 0.5;
      }
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempMA[i + offsetMA];
      deviation = Math.sqrt(outReal[i]);
      {
        const _a: number = deviation, _b: number = optInNbDevUp, _c: number = middle;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        upper = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      lower = middle - deviation * optInNbDevDn;
      den = upper - lower;
      outReal[i] = (inReal[xBegIdx.value + i] - lower) / den;
      if (den === 0.0) {
        outReal[i] = 0.5;
      }
    }
  }
  percentb_tempMA_slot = keepScratch(percentb_tempMA_slot, tempMA);
  return RetCode.SUCCESS;
}

/** @internal */
export function percentbPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PERCENTB', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PERCENTB', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('PERCENTB', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDevUp !== 'number') {
    optInNbDevUp = requireReal('PERCENTB', 'nbDevUp', optInNbDevUp);
  }
  if (typeof optInNbDevDn !== 'number') {
    optInNbDevDn = requireReal('PERCENTB', 'nbDevDn', optInNbDevDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('PERCENTB', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PERCENTB', startIdx, endIdx);
  }
  const guardLookback = percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTB', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('PERCENTB', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('PERCENTB', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('PERCENTB', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = percentbImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PERCENTB', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Bollinger Bands %B: where the input sits relative to its Bollinger Bands, 0 at
 * the lower band and 1 at the upper band. Values below 0 or above 1 mean the input
 * is outside the bands.
 *
 * Formula and more info at
 * [ta-lib.org/functions/percentb](https://ta-lib.org/functions/percentb).
 *
 * **Notes**
 * - An input on the middle band reads `nbDevDn / (nbDevUp + nbDevDn)`: 0.5 with
 *   equal multipliers.
 * - With a simple moving average and both multipliers equal to k, %B = 0.5 + z /
 *   (2k), where z is the z-score of the input in its window.
 * - The result is a ratio; multiply by 100 to read it as a percentage.
 * - Any `maType` other than SMA is a TA-Lib generalisation, as it is for BBANDS:
 *   the deviation stays the population standard deviation about the simple mean.
 * - PERCENTB is bit for bit `(real - lower) / (upper - lower)` computed from
 *   BBANDS' own outputs, and 0.5 wherever those two bands are equal.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link percentbLookback} is a success with empty outputs.
 *
 * @param real - Input data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link PercentbOptions}.
 * @returns `begIdx` and the values; see {@link PercentbResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { MAType, percentb } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = percentb(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 * @see [`bbw`](https://ta-lib.org/functions/bbw)
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 */
export function percentb(real: ArrayLike<number>, options?: PercentbOptions): PercentbResult {
  const o = percentbOptionsOf('PERCENTB', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('PERCENTB', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  let optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('PERCENTB', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PERCENTB', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PERCENTB', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('PERCENTB', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDevUp !== 'number') {
    optInNbDevUp = requireReal('PERCENTB', 'nbDevUp', optInNbDevUp);
  }
  if (typeof optInNbDevDn !== 'number') {
    optInNbDevDn = requireReal('PERCENTB', 'nbDevDn', optInNbDevDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('PERCENTB', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PERCENTB', startIdx, endIdx);
  }
  const guardLookback = percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTB', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('PERCENTB', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('PERCENTB', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('PERCENTB', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = percentbImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PERCENTB', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
