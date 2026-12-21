// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  092526 MF,CC  First version (issue #447).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { maPositional } from '../batch/ma.ts';
import { varPositional } from '../batch/var.ts';
import { PARAM_RANGES, bbwLookbackPositional, bbwOptionsOf } from '../shared/bbw.ts';
import type { BbwOptions, BbwResult, bbwLookback } from '../shared/bbw.ts';

let bbw_tempBuffer_slot: Float64Array | null = null;

/** @internal */
export function bbwImpl(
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
  let i = 0;
  const maBegIdx = new MInteger();
  const maNbElement = new MInteger();
  let offset = 0;
  let middle = 0;
  let deviation = 0;
  let tempReal = 0;
  let upper = 0;
  let lower = 0;
  let tempBuffer!: Float64Array;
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
     * sums' dependency chain hides it; everything downstream of the
     * variance, the square root included, belongs in the tile pass, where
     * it vectorizes.
     */
    const _mid = new Float64Array(256);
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
       * from the two rounded bands, then scaled after the divide, which
       * keeps BBW bit-identical to ((upper - lower) / middle) * 100 over
       * TA_BBANDS' outputs.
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
          outReal[_tileBase + _k] = (upper - lower) / middle * 100.0;
          if (middle === 0.0) {
            outReal[_tileBase + _k] = 0.0;
          }
        }
      } else {
        for (_k = 0; _k < _outIdx - _tileBase; _k += 1) {
          middle = _mid[_k];
          deviation = Math.sqrt(outReal[_tileBase + _k]);
          upper = fma(deviation, optInNbDevUp, middle);
          lower = middle - deviation * optInNbDevDn;
          outReal[_tileBase + _k] = (upper - lower) / middle * 100.0;
          if (middle === 0.0) {
            outReal[_tileBase + _k] = 0.0;
          }
        }
      }
      /* sma.c's re-sum of the previous window, in its order. */
      if (_i <= endIdx && _i === _resumNext) {
        t0 = maTrailing;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        _j = _i - _lookbackTotal;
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
  if (bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  tempBuffer = scratchF64(bbw_tempBuffer_slot, endIdx - startIdx + 1);
  bbw_tempBuffer_slot = null;
  /* Before the variance: it may be written over inReal. */
  const _xr0 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempBuffer, core);
  maBegIdx.value = _xr0.begIdx;
  maNbElement.value = _xr0.count;
  /* From the moving average's begIdx, as TA_BBANDS enters its deviation:
   * the variance's shift and reseed schedule are anchored on its start.
   */
  const _xr1 = varPositional(maBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, outReal, core);
  outBegIdx.value = _xr1.begIdx;
  outNBElement.value = _xr1.count;
  offset = maNbElement.value - outNBElement.value;
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempBuffer[i + offset];
      tempReal = Math.sqrt(outReal[i]) * optInNbDevUp;
      upper = middle + tempReal;
      lower = middle - tempReal;
      outReal[i] = (upper - lower) / middle * 100.0;
      if (middle === 0.0) {
        outReal[i] = 0.0;
      }
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempBuffer[i + offset];
      deviation = Math.sqrt(outReal[i]);
      upper = fma(deviation, optInNbDevUp, middle);
      lower = middle - deviation * optInNbDevDn;
      outReal[i] = (upper - lower) / middle * 100.0;
      if (middle === 0.0) {
        outReal[i] = 0.0;
      }
    }
  }
  bbw_tempBuffer_slot = keepScratch(bbw_tempBuffer_slot, tempBuffer);
  return RetCode.SUCCESS;
}

/** @internal */
export function bbwPositional(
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
    startIdx = requireInt32('BBW', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('BBW', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('BBW', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDevUp !== 'number') {
    optInNbDevUp = requireReal('BBW', 'nbDevUp', optInNbDevUp);
  }
  if (typeof optInNbDevDn !== 'number') {
    optInNbDevDn = requireReal('BBW', 'nbDevDn', optInNbDevDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('BBW', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('BBW', startIdx, endIdx);
  }
  const guardLookback = bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBW', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('BBW', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('BBW', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('BBW', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = bbwImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BBW', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Bollinger BandWidth: the distance between the upper and lower Bollinger Bands as
 * a percentage of the middle band. Low values mark contracting volatility, the
 * setup John Bollinger calls the Squeeze; high values mark expanding volatility.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bbw](https://ta-lib.org/functions/bbw).
 *
 * **Notes**
 * - **The input is assumed positive.** The middle band is the divisor. Where it is
 *   exactly 0 the output is 0. Near zero the divisor is small and the output very
 *   large; no error is returned. A series that reaches or crosses zero, such as an
 *   oscillator or a spread, has no meaningful result here.
 * - With Bollinger's settings (a simple moving average and two deviations on each
 *   side) BBW is 400 times the window's coefficient of variation: its standard
 *   deviation divided by its mean.
 * - The two deviation multipliers enter only through their sum.
 * - The result is in percent: 10 means the bands are 10% of the middle band apart.
 * - Any `maType` other than SMA is a TA-Lib generalisation, as it is for BBANDS:
 *   the deviation stays the population standard deviation about the simple mean.
 * - Wherever the middle band is not 0, BBW is bit for bit
 *   `((upper - lower) / middle) * 100` computed from BBANDS' own outputs.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link bbwLookback} is a success with empty outputs.
 *
 * @param real - Input data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link BbwOptions}.
 * @returns `begIdx` and the values; see {@link BbwResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { MAType, bbw } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = bbw(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 * @see [`percentb`](https://ta-lib.org/functions/percentb)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`natr`](https://ta-lib.org/functions/natr)
 */
export function bbw(real: ArrayLike<number>, options?: BbwOptions): BbwResult {
  const o = bbwOptionsOf('BBW', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('BBW', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  let optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBW', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('BBW', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('BBW', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('BBW', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDevUp !== 'number') {
    optInNbDevUp = requireReal('BBW', 'nbDevUp', optInNbDevUp);
  }
  if (typeof optInNbDevDn !== 'number') {
    optInNbDevDn = requireReal('BBW', 'nbDevDn', optInNbDevDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('BBW', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('BBW', startIdx, endIdx);
  }
  const guardLookback = bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBW', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('BBW', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('BBW', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('BBW', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = bbwImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BBW', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
