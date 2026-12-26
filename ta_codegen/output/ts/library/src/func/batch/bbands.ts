// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  JV       Jesus Viver <324122@cienz.unizar.es>
 *  CC       Claude Code (AI assistant)
 *  KM       Kartik Maheshwari
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112400 MF     Template creation.
 *  010503 MF     Fix to always use SMA for the STDDEV (Thanks to JV).
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070626 MF,CC  Fix #99: realign the middle band when the standard
 *                deviation clamps to a later begIdx than the
 *                (period-independent) MAMA lookback, for
 *                optInTimePeriod >= 34.
 *  071126 MF,CC  Split into an SMA fast path (reuses the moving average as the
 *                mean) and a general MA + STDDEV path, so BBANDS streams as a
 *                composition of the TA_MA and TA_STDDEV streams. Bit-identical.
 *  071626 MF,CC  #117 speed optimization: fuse the SMA fast path's moving
 *                average and standard deviation into a single pass. Bit-identical.
 *  071726 MF,CC  #118 SMA-path deviation now uses the cancellation-free variance
 *                (var.c); two recurrences in one pass. Bit-identical.
 *  072426 MF,CC  Lookback is now max(MA, STDDEV) so it is honest for MA types
 *                whose lookback is below the deviation's (MAMA >= 34, and
 *                TA_MAType_DISABLED); required for streaming (issue #93).
 *  082326 MF,CC  #243 the SMA path's TA_EPSILON test on the variance is replaced
 *                by var.c's scale-relative reseed floor; the square root is
 *                unconditional. Bands no longer collapse on a fine tick.
 *  092226 MF,CC  #434 the SMA path's variance step follows var.c.
 *  120526 KM     Avoid scratch allocations when output buffers are separate.
 *  120526 MF,CC  #655 in place, the general path needs no buffer either, and
 *                the stream composes it again. Bit-identical.
 *  120926 MF,CC  #691 C, Rust and C# batch, SMA path: the divide and square root
 *                move out of the bar loop into the band pass; the peak follows
 *                var.c. Bit-identical.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122426 MF,CC  Fix #762. A window of one price has all three bands on it.
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { stddevLookbackPositional } from '../shared/stddev.ts';
import { stddevPositional } from '../batch/stddev.ts';
import { PARAM_RANGES, bbandsLookbackPositional, bbandsOptionsOf } from '../shared/bbands.ts';
import type { BbandsOptions, BbandsResult, bbandsLookback } from '../shared/bbands.ts';

/** @internal */
export function bbandsImpl(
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
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  if (!(inReal.length + outRealUpperBand.length + outRealMiddleBand.length + outRealLowerBand.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let retCode: RetCode = RetCode.SUCCESS;
  let i = 0;
  let maBegIdx = 0;
  let shiftIdx = 0;
  let firstIdx = 0;
  let j = 0;
  let pairStep = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let tempBuffer1!: Float64Array;
  let tempBuffer2!: Float64Array;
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
  if ((outRealUpperBand === outRealMiddleBand) || (outRealUpperBand === outRealLowerBand) || (outRealMiddleBand === outRealLowerBand)) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === MAType.SMA) {
    /* SMA fast path: the middle band (SMA) and the standard deviation share one
     * pass over the window below. Bit-identical to the general MA + STDDEV path
     * (which the stream composes for every MA type).
     *
     * Identify TWO temporary buffers among the outputs so the calculation
     * needs no memory allocation; whenever possible make tempBuffer1 be the
     * middle band output, saving one copy operation.
     */
    if ((inReal === outRealUpperBand)) {
      tempBuffer1 = outRealMiddleBand;
      tempBuffer2 = outRealLowerBand;
    } else if ((inReal === outRealLowerBand)) {
      tempBuffer1 = outRealMiddleBand;
      tempBuffer2 = outRealUpperBand;
    } else if ((inReal === outRealMiddleBand)) {
      tempBuffer1 = outRealLowerBand;
      tempBuffer2 = outRealUpperBand;
    } else {
      tempBuffer1 = outRealMiddleBand;
      tempBuffer2 = outRealUpperBand;
    }
    /* Check that the caller is not doing tricky things.
     * (like using the input buffer in two output!)
     */
    if ((tempBuffer1 === inReal) || (tempBuffer2 === inReal)) {
      return RetCode.BAD_PARAM;
    }
    /* One pass with two independent recurrences: the SMA running sum (maTotal,
     * mean -> tempBuffer1, bit-identical to TA_MA(SMA)) and the shifted-data
     * variance (-> tempBuffer2, bit-identical to TA_STDDEV/TA_VAR - see var.c).
     * The variance carries its own shift and reseed; the SMA sum is untouched by
     * it. tempBuffer1/2 never alias inReal (checked above).
     */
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
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    let t3 = 0;
    let _i = 0;
    let _j = 0;
    let _outIdx = 0;
    let _trailingIdx = 0;
    let _windowStart = 0;
    let _lookbackTotal = 0;
    let _barsSinceReseed = 0;
    let _runEndIdx = 0;
    let _resumInterval = 0;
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
    _resumInterval = 4096;
    while (_resumInterval < ((32 * optInTimePeriod) | 0)) {
      _resumInterval <<= 1;
    }
    _runEndIdx = startIdx + _resumInterval - 1;
    _barsSinceReseed = ((32 * optInTimePeriod) | 0);
    _peakTotal2 = varTotal2;
    while (_i <= endIdx) {
      if (_runEndIdx > endIdx) {
        _runEndIdx = endIdx;
      }
      do {
        maTotal += inReal[_i] - maTrailing;
        _tempReal = inReal[_i] - shift;
        varTotal1 += _tempReal;
        _tempReal *= _tempReal;
        varTotal2 += _tempReal;
        _peakTotal2 = (varTotal2 > _peakTotal2) ? varTotal2 : _peakTotal2;
        meanValue1 = varTotal1 * _invPeriod;
        variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
        tempBuffer1[_outIdx] = maTotal / optInTimePeriod;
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
          /* The floor from var.c, verbatim: it owns the sign, so the
           * square root below can be unconditional.
           */
          if (variance < 1e-12 * (varTotal2 * _invPeriod)) {
            variance = 0.0;
          }
          _tempReal = inReal[_windowStart] - shift;
          varTotal1 -= _tempReal;
          _tempReal *= _tempReal;
          varTotal2 -= _tempReal;
        }
        /* The TA_EPSILON test that used to stand here compared a SQUARED
         * quantity to a fixed 1e-14 and flattened all three bands onto each
         * other for any finely quoted series (#243). What replaces it skips
         * the root ONLY where the answer is already known, because the
         * rebuild above has made it exactly 0 -- worth doing because
         * this root, unlike stddev.c's, sits in the fused loop with a
         * carried dependency and cannot vectorize, so running it on flat
         * input cost 1.59x.
         *
         * `!= 0.0` and not `> 0.0`: the two differ only on NaN, and `> 0.0`
         * sends it to the false arm, which would emit a zero-width band
         * where stddev.c, BBANDS' own non-SMA paths and BBANDS_Open all
         * return NaN. Reaching it needs a squared deviation to overflow
         * (|x| ~ 1.3e154, far outside TA_REAL_MAX), so nothing in the
         * declared domain can tell the two apart -- but there is no reason
         * to buy the disagreement, and `!= 0.0` is what this is for.
         */
        if (variance !== 0.0) {
          tempBuffer2[_outIdx] = Math.sqrt(variance);
        } else {
          /* Every bar of the window is this price. The running sum's
           * mean is a rounding away from it, which would leave the
           * price outside its own bands (#762).
           */
          tempBuffer2[_outIdx] = 0.0;
          tempBuffer1[_outIdx] = inReal[_i];
        }
        _outIdx += 1;
        _i += 1;
      } while (_i <= _runEndIdx);
      /* sma.c's re-sum of the previous window, in its order. */
      if (_i <= endIdx) {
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
        _runEndIdx = _i + _resumInterval - 1;
      }
    }
    outNBElement.value = _outIdx;
    outBegIdx.value = startIdx;
    /* Copy the MA calculation into the middle band ouput, unless
     * the calculation was done into it already!
     */
    if (!(tempBuffer1 === outRealMiddleBand)) {
      outRealMiddleBand.set(tempBuffer1.subarray(0, outNBElement.value), 0);
    }
    /* Now do a tight loop to calculate the upper/lower band at the same time.
     * Store the lower band first: Java's C2 leaves this loop scalar when the
     * upper band is stored last.
     */
    if (optInNbDevUp === optInNbDevDn) {
      for (i = 0; i < outNBElement.value; i += 1) {
        tempReal = tempBuffer2[i] * optInNbDevUp;
        tempReal2 = outRealMiddleBand[i];
        outRealLowerBand[i] = tempReal2 - tempReal;
        outRealUpperBand[i] = tempReal2 + tempReal;
      }
    } else {
      for (i = 0; i < outNBElement.value; i += 1) {
        tempReal = tempBuffer2[i];
        tempReal2 = outRealMiddleBand[i];
        outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
        {
          const _a: number = tempReal, _b: number = optInNbDevUp, _c: number = tempReal2;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          outRealUpperBand[i] = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
    }
    return RetCode.SUCCESS;
  }
  /* General path (every MA type other than SMA): the middle band is the moving
   * average and the deviation is the standard deviation of the input, combined
   * at the same bar.
   */
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Without this the moving average below runs first, and for the MA types whose
   * lookback is BELOW the deviation's - TA_MAType_DISABLED (MA lookback 0) and
   * TA_MAType_MAMA at optInTimePeriod >= 34 - it reads the whole range and
   * computes a middle band the empty standard deviation then discards.
   * Observably identical (the empty deviation already yields 0,0 here), but it
   * is the difference between "a range that ends before the lookback reads nothing"
   * being true of this function and being false: with a caller-supplied inReal
   * that stops short of endIdx, that discarded work is an out-of-bounds read.
   * The SMA fast path above needs no such guard - its own lookback IS the
   * deviation's, so its clamp already covers it. Pinned by the zero-length
   * no-I/O probe over every guarded core, at every MA type.
   */
  if (bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* A deviation of 0 is a window of one price. An average that has settled on
   * it is a rounding away, which would leave the price outside its own bands
   * (#762): take the price. A recursive average still catching up is not
   * within rounding, and stays. Such a window holds an equal pair at any step
   * below the period, so testing one pair per step misses none.
   */
  /* The moving average begins no earlier than the deviation, so both fit the
   * outputs and are computed straight into them. Neither goes into the output
   * that is the input: the search reads the price.
   */
  if (startIdx >= stddevLookbackPositional(optInTimePeriod, 1.0, core) || maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) >= stddevLookbackPositional(optInTimePeriod, 1.0, core)) {
    if ((inReal === outRealUpperBand)) {
      tempBuffer1 = outRealMiddleBand;
      tempBuffer2 = outRealLowerBand;
    } else if ((inReal === outRealMiddleBand)) {
      tempBuffer1 = outRealLowerBand;
      tempBuffer2 = outRealUpperBand;
    } else {
      tempBuffer1 = outRealMiddleBand;
      tempBuffer2 = outRealUpperBand;
    }
    const _xr1 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempBuffer1, core);
    outBegIdx.value = _xr1.begIdx;
    outNBElement.value = _xr1.count;
    retCode = RetCode.SUCCESS;
    if (outNBElement.value === 0) {
      outNBElement.value = 0;
      return retCode;
    }
    const _xr2 = stddevPositional(outBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, tempBuffer2, core);
    outBegIdx.value = _xr2.begIdx;
    outNBElement.value = _xr2.count;
    retCode = RetCode.SUCCESS;
    firstIdx = outBegIdx.value;
    pairStep = optInTimePeriod - 1;
    i = 0;
    while (i < outNBElement.value) {
      if (inReal[firstIdx + i] === inReal[firstIdx + i - 1]) {
        for (j = i; j < outNBElement.value && (j < i + pairStep || tempBuffer2[j] <= 0.0); j += 1) {
          if (tempBuffer2[j] <= 0.0 && Math.abs(tempBuffer1[j] - inReal[firstIdx + j]) <= 4e-12 * Math.abs(inReal[firstIdx + j])) {
            tempBuffer1[j] = inReal[firstIdx + j];
          }
        }
        i = j;
      } else {
        i += pairStep;
      }
    }
    if (!(tempBuffer1 === outRealMiddleBand)) {
      outRealMiddleBand.set(tempBuffer1.subarray(0, outNBElement.value), 0);
    }
    if (!(tempBuffer2 === outRealUpperBand)) {
      outRealUpperBand.set(tempBuffer2.subarray(0, outNBElement.value), 0);
    }
    if (optInNbDevUp === optInNbDevDn) {
      for (i = 0; i < outNBElement.value; i += 1) {
        tempReal = outRealUpperBand[i] * optInNbDevUp;
        tempReal2 = outRealMiddleBand[i];
        outRealUpperBand[i] = tempReal2 + tempReal;
        outRealLowerBand[i] = tempReal2 - tempReal;
      }
    } else {
      for (i = 0; i < outNBElement.value; i += 1) {
        tempReal = outRealUpperBand[i];
        tempReal2 = outRealMiddleBand[i];
        {
          const _a: number = tempReal, _b: number = optInNbDevUp, _c: number = tempReal2;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          outRealUpperBand[i] = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
      }
    }
    return RetCode.SUCCESS;
  }
  /* The moving average begins earlier and has more values than the outputs
   * hold, so it alone gets a buffer.
   */
  if ((inReal === outRealUpperBand)) {
    tempBuffer2 = outRealLowerBand;
  } else {
    tempBuffer2 = outRealUpperBand;
  }
  tempBuffer1 = new Float64Array(endIdx - startIdx + 1);
  const _xr4 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempBuffer1, core);
  outBegIdx.value = _xr4.begIdx;
  outNBElement.value = _xr4.count;
  retCode = RetCode.SUCCESS;
  if (outNBElement.value === 0) {
    outNBElement.value = 0;
    return retCode;
  }
  /* Remember where the moving average begins, to realign it below. */
  maBegIdx = outBegIdx.value;
  const _xr5 = stddevPositional(outBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, tempBuffer2, core);
  outBegIdx.value = _xr5.begIdx;
  outNBElement.value = _xr5.count;
  retCode = RetCode.SUCCESS;
  /* The standard deviation (lookback optInTimePeriod-1) clamps to a later
   * begIdx than the moving average did - as with TA_MAType_MAMA (constant
   * lookback 32) and optInTimePeriod >= 34 - so read the moving average from
   * that shift, pairing both at the same bar. The guarded subtraction keeps
   * shiftIdx non-negative even when the standard deviation produced no output
   * (an empty range leaves *outBegIdx at 0).
   */
  if (outBegIdx.value > maBegIdx) {
    shiftIdx = outBegIdx.value - maBegIdx;
  } else {
    shiftIdx = 0;
  }
  firstIdx = outBegIdx.value;
  pairStep = optInTimePeriod - 1;
  i = 0;
  while (i < outNBElement.value) {
    if (inReal[firstIdx + i] === inReal[firstIdx + i - 1]) {
      for (j = i; j < outNBElement.value && (j < i + pairStep || tempBuffer2[j] <= 0.0); j += 1) {
        if (tempBuffer2[j] <= 0.0 && Math.abs(tempBuffer1[j + shiftIdx] - inReal[firstIdx + j]) <= 4e-12 * Math.abs(inReal[firstIdx + j])) {
          tempBuffer1[j + shiftIdx] = inReal[firstIdx + j];
        }
      }
      i = j;
    } else {
      i += pairStep;
    }
  }
  outRealMiddleBand.set(tempBuffer1.subarray(shiftIdx, shiftIdx + outNBElement.value), 0);
  if (!(tempBuffer2 === outRealUpperBand)) {
    outRealUpperBand.set(tempBuffer2.subarray(0, outNBElement.value), 0);
  }
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = outRealUpperBand[i] * optInNbDevUp;
      tempReal2 = outRealMiddleBand[i];
      outRealUpperBand[i] = tempReal2 + tempReal;
      outRealLowerBand[i] = tempReal2 - tempReal;
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = outRealUpperBand[i];
      tempReal2 = outRealMiddleBand[i];
      {
        const _a: number = tempReal, _b: number = optInNbDevUp, _c: number = tempReal2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        outRealUpperBand[i] = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
    }
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function bbandsPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('BBANDS', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('BBANDS', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('BBANDS', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDevUp !== 'number') {
    optInNbDevUp = requireReal('BBANDS', 'nbDevUp', optInNbDevUp);
  }
  if (typeof optInNbDevDn !== 'number') {
    optInNbDevDn = requireReal('BBANDS', 'nbDevDn', optInNbDevDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('BBANDS', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('BBANDS', startIdx, endIdx);
  }
  const guardLookback = bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBANDS', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('BBANDS', 'real', inReal, guardInLen);
  }
  if (!(outRealUpperBand instanceof Float64Array && outRealUpperBand.length >= guardOutLen && outRealUpperBand.length > 0 && Number.isInteger(outRealUpperBand.length))) {
    requireOutput('BBANDS', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  }
  if (!(outRealMiddleBand instanceof Float64Array && outRealMiddleBand.length >= guardOutLen && outRealMiddleBand.length > 0 && Number.isInteger(outRealMiddleBand.length))) {
    requireOutput('BBANDS', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  }
  if (!(outRealLowerBand instanceof Float64Array && outRealLowerBand.length >= guardOutLen && outRealLowerBand.length > 0 && Number.isInteger(outRealLowerBand.length))) {
    requireOutput('BBANDS', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outRealUpperBand !== inRealF64 && overlaps(outRealUpperBand, inRealF64)) {
    if (overlapsPartly(outRealUpperBand, inRealF64)) {
      throw sharedMemory('BBANDS', 'outUpperBand', 'real');
    }
    inRealBody = outRealUpperBand;
  }
  if (outRealMiddleBand !== inRealF64 && overlaps(outRealMiddleBand, inRealF64)) {
    if (overlapsPartly(outRealMiddleBand, inRealF64)) {
      throw sharedMemory('BBANDS', 'outMiddleBand', 'real');
    }
    inRealBody = outRealMiddleBand;
  }
  if (outRealLowerBand !== inRealF64 && overlaps(outRealLowerBand, inRealF64)) {
    if (overlapsPartly(outRealLowerBand, inRealF64)) {
      throw sharedMemory('BBANDS', 'outLowerBand', 'real');
    }
    inRealBody = outRealLowerBand;
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('BBANDS', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = bbandsImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BBANDS', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Bollinger Bands: a moving-average middle band with upper and lower bands offset
 * by a multiple of the standard deviation. Used to gauge relative price
 * volatility.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bbands](https://ta-lib.org/functions/bbands).
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link bbandsLookback} is a success with empty outputs.
 *
 * @param real - Input data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link BbandsOptions}.
 * @returns `begIdx` and the values; see {@link BbandsResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type, two buffers sharing memory or a buffer sharing memory with a
 *   `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { MAType, bbands } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = bbands(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function bbands(real: ArrayLike<number>, options?: BbandsOptions): BbandsResult {
  const o = bbandsOptionsOf('BBANDS', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('BBANDS', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  let optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBANDS', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('BBANDS', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('BBANDS', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('BBANDS', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDevUp !== 'number') {
    optInNbDevUp = requireReal('BBANDS', 'nbDevUp', optInNbDevUp);
  }
  if (typeof optInNbDevDn !== 'number') {
    optInNbDevDn = requireReal('BBANDS', 'nbDevDn', optInNbDevDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('BBANDS', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('BBANDS', startIdx, endIdx);
  }
  const guardLookback = bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBANDS', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('BBANDS', 'real', inReal, guardInLen);
  }
  if (outRealUpperBandArg !== undefined && !(outRealUpperBandArg instanceof Float64Array && outRealUpperBandArg.length >= guardOutLen && outRealUpperBandArg.length > 0 && Number.isInteger(outRealUpperBandArg.length))) {
    requireOutput('BBANDS', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined && !(outRealMiddleBandArg instanceof Float64Array && outRealMiddleBandArg.length >= guardOutLen && outRealMiddleBandArg.length > 0 && Number.isInteger(outRealMiddleBandArg.length))) {
    requireOutput('BBANDS', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined && !(outRealLowerBandArg instanceof Float64Array && outRealLowerBandArg.length >= guardOutLen && outRealLowerBandArg.length > 0 && Number.isInteger(outRealLowerBandArg.length))) {
    requireOutput('BBANDS', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
  }
  const outRealUpperBand = outRealUpperBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealUpperBandArg;
  const outRealMiddleBand = outRealMiddleBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealMiddleBandArg;
  const outRealLowerBand = outRealLowerBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealLowerBandArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outRealUpperBandArg !== undefined && inRealF64 === inReal && outRealUpperBand !== inRealF64 && overlaps(outRealUpperBand, inRealF64)) {
    if (overlapsPartly(outRealUpperBand, inRealF64)) {
      throw sharedMemory('BBANDS', 'outUpperBand', 'real');
    }
    inRealBody = outRealUpperBand;
  }
  if (outRealMiddleBandArg !== undefined && inRealF64 === inReal && outRealMiddleBand !== inRealF64 && overlaps(outRealMiddleBand, inRealF64)) {
    if (overlapsPartly(outRealMiddleBand, inRealF64)) {
      throw sharedMemory('BBANDS', 'outMiddleBand', 'real');
    }
    inRealBody = outRealMiddleBand;
  }
  if (outRealLowerBandArg !== undefined && inRealF64 === inReal && outRealLowerBand !== inRealF64 && overlaps(outRealLowerBand, inRealF64)) {
    if (overlapsPartly(outRealLowerBand, inRealF64)) {
      throw sharedMemory('BBANDS', 'outLowerBand', 'real');
    }
    inRealBody = outRealLowerBand;
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('BBANDS', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = bbandsImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BBANDS', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}
