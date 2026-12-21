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
 *  071626 MF,CC  Initial version (#119).
 *  092726 MF,CC  0 on a slow window of zero bars for the windowed MA types (#454).
 *  092826 MF,CC  #459 fuse the fast and slow SMA into one pass over the input:
 *                two running sums, no intermediate buffer, no allocation.
 *                Bit-identical.
 *  092826 MF,CC  Fuse the fast and slow EMA into one pass (#459).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  In place, the windowed MA types count zero bars before the
 *                input is overwritten (#633).
 *  121426 MF,CC  Fix #690. SMA path in TA_SMA's running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

import { EMAVariation, MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { PARAM_RANGES, pvoLookbackPositional, pvoOptionsOf } from '../shared/pvo.ts';
import type { PvoOptions, PvoResult, pvoLookback } from '../shared/pvo.ts';

let pvo_tempBuffer_slot: Float64Array | null = null;

/** @internal */
export function pvoImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inVolume: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  if (!(inVolume.length + outReal.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let tempBuffer!: Float64Array;
  let tempReal = 0;
  let tempInteger = 0;
  const fastBeg = new MInteger();
  const fastNb = new MInteger();
  let offset = 0;
  let slowLookback = 0;
  let windowed = 0;
  let zeroRun = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.EMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Without this the fast MA below runs first, and its lookback is SMALLER
   * than pvo's own — so it reads the whole range and computes a result the
   * empty slow MA then discards. Observably identical (the slow MA's own early
   * return already yields 0,0 here), but it is the difference between "a range
   * that ends before the lookback reads nothing" being true of this function and
   * being false: with a caller-supplied inVolume that stops short of endIdx, that
   * discarded work is an out-of-bounds read. Pinned by the zero-length no-I/O
   * probe over every guarded core.
   */
  if (maLookbackPositional((optInSlowPeriod > optInFastPeriod ? optInSlowPeriod : optInFastPeriod), (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInMAType === MAType.SMA) {
    /* SMA fast path: the fast window is the newest optInFastPeriod bars of the
     * slow one, so ONE pass over the input serves both moving averages - two
     * running sums, no intermediate buffer and no allocation, where the general
     * path below makes two passes and allocates the fast MA in full.
     *
     * Bit-identical to that path. Each sum sees exactly the add/subtract
     * sequence TA_SMA gives it at its own period, starting from its own first
     * output bar - which is why the fast sum is walked alone over the bars the
     * slow MA does not reach (its running total is path-dependent, so arriving
     * at the first output bar by a shorter route would change the low bits) -
     * and each quotient is the total divided by the period. Each leaving value
     * starts at 0.0, so the first step is the exact add that ends TA_SMA's seed.
     *
     * SMA is one of the windowed types, so the dead-window rule of #454 applies
     * here too: _zeroRun is the same counter the general path keeps, warmed over
     * the same bars (which are the bars the slow sum is seeded from) and held at
     * the slow lookback once the window is dead.
     *
     * inVolume may alias outReal, as it may in the general path. outReal[_outIdx]
     * is written at bar _i with _outIdx <= _i-optInSlowPeriod+1 <= both trailing
     * indices, and every read of bar _i happens before that write, so no bar is
     * overwritten before its last read.
     *
     * Every read is inside [0, endIdx]: the guard above leaves the slow
     * lookback no greater than endIdx, and the public tier rejects
     * endIdx < startIdx, so _slowStart <= endIdx and the seeding loops stop
     * one bar below it. There is nothing left for an empty-output arm to
     * catch, which is why this path has none.
     */
    let _fastTotal = 0;
    let _slowTotal = 0;
    let _fastLeaving = 0;
    let _slowLeaving = 0;
    let _slowMA = 0;
    let _i = 0;
    let _j = 0;
    let _outIdx = 0;
    let _fastStart = 0;
    let _slowStart = 0;
    let _fastTrailing = 0;
    let _slowTrailing = 0;
    let _fastInterval = 0;
    let _slowInterval = 0;
    let _fastNext = 0;
    let _slowNext = 0;
    let _runEndIdx = 0;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    let t3 = 0;
    let _tempReal = 0;
    let _slowLookback = 0;
    let _zeroRun = 0;
    /* Make sure slow is really slower than the fast period! if not, swap... */
    if (optInSlowPeriod < optInFastPeriod) {
      tempInteger = optInSlowPeriod;
      optInSlowPeriod = optInFastPeriod;
      optInFastPeriod = tempInteger;
    }
    _fastStart = optInFastPeriod - 1;
    if (_fastStart < startIdx) {
      _fastStart = startIdx;
    }
    _slowStart = optInSlowPeriod - 1;
    if (_slowStart < startIdx) {
      _slowStart = startIdx;
    }
    _fastTrailing = _fastStart - (optInFastPeriod - 1);
    _fastTotal = 0.0;
    _fastLeaving = 0.0;
    for (_j = _fastTrailing; _j < _fastStart; _j += 1) {
      _fastTotal += inVolume[_j];
    }
    /* One loop seeds the slow sum and warms the dead-window counter: the bars
     * it walks, [_slowStart-_slowLookback, _slowStart), are exactly the ones
     * the general path warms _zeroRun over.
     */
    _slowLookback = optInSlowPeriod - 1;
    _zeroRun = 0;
    _slowTrailing = _slowStart - _slowLookback;
    _slowTotal = 0.0;
    _slowLeaving = 0.0;
    for (_j = _slowTrailing; _j < _slowStart; _j += 1) {
      _slowTotal += inVolume[_j];
      _zeroRun = (Math.abs(inVolume[_j]) <= 0.0) ? _zeroRun + 1 : 0;
    }
    _fastInterval = 4096;
    while (_fastInterval < ((32 * optInFastPeriod) | 0)) {
      _fastInterval <<= 1;
    }
    _slowInterval = 4096;
    while (_slowInterval < ((32 * optInSlowPeriod) | 0)) {
      _slowInterval <<= 1;
    }
    _fastNext = _fastStart + _fastInterval;
    _slowNext = _slowStart + _slowInterval;
    _outIdx = 0;
    _i = _fastStart;
    while (_i <= endIdx) {
      _runEndIdx = endIdx;
      if (_fastNext <= _runEndIdx) {
        _runEndIdx = _fastNext - 1;
      }
      if (_slowNext <= _runEndIdx) {
        _runEndIdx = _slowNext - 1;
      }
      if (_i < _slowStart) {
        /* The bars the fast MA has and the slow one does not: advance the fast sum
         * alone. No output, but the sum must arrive at _slowStart along the same
         * path TA_SMA would have taken.
         */
        if (_slowStart <= _runEndIdx) {
          _runEndIdx = _slowStart - 1;
        }
        while (_i <= _runEndIdx) {
          _fastTotal += inVolume[_i] - _fastLeaving;
          _fastLeaving = inVolume[_fastTrailing];
          _fastTrailing += 1;
          _i += 1;
        }
      } else {
        while (_i <= _runEndIdx) {
          _zeroRun = (Math.abs(inVolume[_i]) <= 0.0) ? _zeroRun + 1 : 0;
          _fastTotal += inVolume[_i] - _fastLeaving;
          _fastLeaving = inVolume[_fastTrailing];
          _fastTrailing += 1;
          _slowTotal += inVolume[_i] - _slowLeaving;
          _slowLeaving = inVolume[_slowTrailing];
          _slowTrailing += 1;
          _slowMA = _slowTotal / optInSlowPeriod;
          if (_zeroRun > _slowLookback) {
            _zeroRun = _slowLookback;
            outReal[_outIdx] = 0.0;
          } else if (!((-0.00000000000001 < _slowMA) && (_slowMA < 0.00000000000001))) {
            outReal[_outIdx] = (_fastTotal / optInFastPeriod - _slowMA) / _slowMA * 100.0;
          } else {
            outReal[_outIdx] = 0.0;
          }
          _outIdx += 1;
          _i += 1;
        }
      }
      /* sma.c's re-sum of the previous window, in its order, on each
       * sum's own bars.
       */
      if (_i <= endIdx && _i === _fastNext) {
        t0 = _fastLeaving;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        _j = _i - (optInFastPeriod - 1);
        while (_j + 3 < _i) {
          t1 += inVolume[_j];
          t2 += inVolume[_j + 1];
          t3 += inVolume[_j + 2];
          t0 += inVolume[_j + 3];
          _j += 4;
        }
        if (_j < _i) {
          t1 += inVolume[_j];
        }
        if (_j + 1 < _i) {
          t2 += inVolume[_j + 1];
        }
        if (_j + 2 < _i) {
          t3 += inVolume[_j + 2];
        }
        for (_j = optInFastPeriod & 3; _j > 0; _j -= 1) {
          _tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = _tempReal;
        }
        _fastTotal = t0 + t1 + (t2 + t3);
        _fastNext += _fastInterval;
      }
      if (_i <= endIdx && _i === _slowNext) {
        t0 = _slowLeaving;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        _j = _i - (optInSlowPeriod - 1);
        while (_j + 3 < _i) {
          t1 += inVolume[_j];
          t2 += inVolume[_j + 1];
          t3 += inVolume[_j + 2];
          t0 += inVolume[_j + 3];
          _j += 4;
        }
        if (_j < _i) {
          t1 += inVolume[_j];
        }
        if (_j + 1 < _i) {
          t2 += inVolume[_j + 1];
        }
        if (_j + 2 < _i) {
          t3 += inVolume[_j + 2];
        }
        for (_j = optInSlowPeriod & 3; _j > 0; _j -= 1) {
          _tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = _tempReal;
        }
        _slowTotal = t0 + t1 + (t2 + t3);
        _slowNext += _slowInterval;
      }
    }
    outBegIdx.value = _slowStart;
    outNBElement.value = _outIdx;
    return RetCode.SUCCESS;
  }
  if (optInMAType === MAType.EMA) {
    /* EMA fast path: both recursions in one loop, no buffer. Bit-identical to
     * the general path only while each EMA is seeded on the bar TA_EMA seeds
     * it and keeps ema.c's recursion spelling: under SMA_SEED the fast EMA
     * starts earlier than the slow one, and a shared seed bar would change
     * every output.
     */
    let _eFastK = 0;
    let _eSlowK = 0;
    let _eFast = 0;
    let _eSlow = 0;
    let _eX = 0;
    let _eFastBeta = 0;
    let _eSlowBeta = 0;
    let _eN = 0;
    let _eToday = 0;
    let _eFastToday = 0;
    let _eSlowToday = 0;
    let _eSlowStart = 0;
    let _eOutIdx = 0;
    if (optInSlowPeriod < optInFastPeriod) {
      tempInteger = optInSlowPeriod;
      optInSlowPeriod = optInFastPeriod;
      optInFastPeriod = tempInteger;
    }
    _eFastBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
    _eFastK = 1.0 - _eFastBeta;
    if (_eFastBeta < 0.5) {
      _eFastBeta = 1.0 - _eFastK;
    }
    _eSlowBeta = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
    _eSlowK = 1.0 - _eSlowBeta;
    if (_eSlowBeta < 0.5) {
      _eSlowBeta = 1.0 - _eSlowK;
    }
    _eFastToday = emaLookbackPositional(optInFastPeriod, core);
    if (_eFastToday < startIdx) {
      _eFastToday = startIdx;
    }
    _eFastToday -= emaLookbackPositional(optInFastPeriod, core);
    _eSlowStart = emaLookbackPositional(optInSlowPeriod, core);
    if (_eSlowStart < startIdx) {
      _eSlowStart = startIdx;
    }
    _eSlowToday = _eSlowStart - emaLookbackPositional(optInSlowPeriod, core);
    /* The first-bar seed: both EMA start on inVolume[0], as each does in
     * the general path, so the two stay bit-identical.
     */
    if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
      _eFast = inVolume[0];
      _eSlow = inVolume[0];
      _eToday = 1;
      while (_eToday <= _eSlowStart) {
        _eX = inVolume[_eToday++];
        {
          const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * _eX;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          _eFast = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        {
          const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * _eX;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          _eSlow = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
    } else {
      _eFast = 0.0;
      for (_eN = 0; _eN < optInFastPeriod; _eN += 1) {
        _eFast += inVolume[_eFastToday++];
      }
      _eFast = _eFast / optInFastPeriod;
      while (_eFastToday <= _eSlowStart) {
        {
          const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * inVolume[_eFastToday++];
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          _eFast = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      _eSlow = 0.0;
      for (_eN = 0; _eN < optInSlowPeriod; _eN += 1) {
        _eSlow += inVolume[_eSlowToday++];
      }
      _eSlow = _eSlow / optInSlowPeriod;
      while (_eSlowToday <= _eSlowStart) {
        {
          const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * inVolume[_eSlowToday++];
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          _eSlow = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
    }
    _eOutIdx = 0;
    if (!((-0.00000000000001 < _eSlow) && (_eSlow < 0.00000000000001))) {
      outReal[_eOutIdx] = (_eFast - _eSlow) / _eSlow * 100.0;
    } else {
      outReal[_eOutIdx] = 0.0;
    }
    _eOutIdx += 1;
    _eToday = _eSlowStart + 1;
    while (_eToday <= endIdx) {
      _eX = inVolume[_eToday++];
      {
        const _a: number = _eFastBeta, _b: number = _eFast, _c: number = _eFastK * _eX;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        _eFast = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = _eSlowBeta, _b: number = _eSlow, _c: number = _eSlowK * _eX;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        _eSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      if (!((-0.00000000000001 < _eSlow) && (_eSlow < 0.00000000000001))) {
        outReal[_eOutIdx] = (_eFast - _eSlow) / _eSlow * 100.0;
      } else {
        outReal[_eOutIdx] = 0.0;
      }
      _eOutIdx += 1;
    }
    outBegIdx.value = _eSlowStart;
    outNBElement.value = _eOutIdx;
    return RetCode.SUCCESS;
  }
  /* Allocate an intermediate buffer. */
  tempBuffer = scratchF64(pvo_tempBuffer_slot, endIdx - startIdx + 1);
  pvo_tempBuffer_slot = null;
  /* Make sure slow is really slower than
   * the fast period! if not, swap...
   */
  if (optInSlowPeriod < optInFastPeriod) {
    /* swap */
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  if ((inVolume === outReal)) {
    /* In place, the slow MA in outReal would overwrite the bars the
     * dead-window count reads. So the slow MA goes to tempBuffer and a dead
     * bar's slow MA is zeroed there, which the combine answers with 0 as the
     * count would, before the fast MA overwrites the input. Same bits as the
     * path below.
     */
    const _xr6 = maPositional(startIdx, endIdx, inVolume, optInSlowPeriod, (optInMAType as MAType), tempBuffer, core);
    outBegIdx.value = _xr6.begIdx;
    outNBElement.value = _xr6.count;
    slowLookback = maLookbackPositional(optInSlowPeriod, (optInMAType as MAType), core);
    windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
    if (windowed !== 0) {
      zeroRun = 0;
      for (i = outBegIdx.value - slowLookback; i < outBegIdx.value; i += 1) {
        zeroRun = (Math.abs(inVolume[i]) <= 0.0) ? zeroRun + 1 : 0;
      }
      for (i = 0; i < outNBElement.value; i += 1) {
        zeroRun = (Math.abs(inVolume[outBegIdx.value + i]) <= 0.0) ? zeroRun + 1 : 0;
        if (zeroRun > slowLookback) {
          zeroRun = slowLookback;
          tempBuffer[i] = 0.0;
        }
      }
    }
    const _xr7 = maPositional(startIdx, endIdx, inVolume, optInFastPeriod, (optInMAType as MAType), outReal, core);
    fastBeg.value = _xr7.begIdx;
    fastNb.value = _xr7.count;
    /* outReal[i+offset] is read before any write reaches it: offset >= 0. */
    offset = fastNb.value - outNBElement.value;
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = tempBuffer[i];
      if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        outReal[i] = (outReal[i + offset] - tempReal) / tempReal * 100.0;
      } else {
        outReal[i] = 0.0;
      }
    }
    pvo_tempBuffer_slot = keepScratch(pvo_tempBuffer_slot, tempBuffer);
    return RetCode.SUCCESS;
  }
  /* Calculate the fast MA into the tempBuffer. */
  const _xr8 = maPositional(startIdx, endIdx, inVolume, optInFastPeriod, (optInMAType as MAType), tempBuffer, core);
  fastBeg.value = _xr8.begIdx;
  fastNb.value = _xr8.count;
  /* Calculate the slow MA into the output. */
  const _xr9 = maPositional(startIdx, endIdx, inVolume, optInSlowPeriod, (optInMAType as MAType), outReal, core);
  outBegIdx.value = _xr9.begIdx;
  outNBElement.value = _xr9.count;
  /* fastNb - *outNBElement == slowBeg - fastBeg (the fast MA has at least as
   * many outputs), so tempBuffer[i+offset] is the fast MA at the same bar as
   * outReal[i], with a non-negative index. An empty slow MA skips the loop.
   */
  offset = fastNb.value - outNBElement.value;
  /* A windowed slow MA (SMA, WMA, TRIMA, HMA) over bars that are all exactly
   * zero is exactly zero, but its running sums leave residue there that
   * TA_IS_ZERO does not catch, and residue over residue is noise where 0 is
   * documented. zeroRun counts the trailing zero bars, held at slowLookback once
   * the window is dead. The recursive MA types really are nonzero on such a
   * window, so they keep the plain loop.
   */
  slowLookback = maLookbackPositional(optInSlowPeriod, (optInMAType as MAType), core);
  windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
  zeroRun = 0;
  for (i = outBegIdx.value - slowLookback; i < outBegIdx.value; i += 1) {
    zeroRun = (Math.abs(inVolume[i]) <= 0.0) ? zeroRun + 1 : 0;
  }
  if (windowed !== 0) {
    for (i = 0; i < outNBElement.value; i += 1) {
      zeroRun = (Math.abs(inVolume[outBegIdx.value + i]) <= 0.0) ? zeroRun + 1 : 0;
      tempReal = outReal[i];
      if (zeroRun > slowLookback) {
        zeroRun = slowLookback;
        outReal[i] = 0.0;
      } else if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        outReal[i] = (tempBuffer[i + offset] - tempReal) / tempReal * 100.0;
      } else {
        outReal[i] = 0.0;
      }
    }
  } else {
    /* Calculate ((fast MA)-(slow MA))/(slow MA) in the output. */
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = outReal[i];
      if (!((-0.00000000000001 < tempReal) && (tempReal < 0.00000000000001))) {
        outReal[i] = (tempBuffer[i + offset] - tempReal) / tempReal * 100.0;
      } else {
        outReal[i] = 0.0;
      }
    }
  }
  pvo_tempBuffer_slot = keepScratch(pvo_tempBuffer_slot, tempBuffer);
  return RetCode.SUCCESS;
}

/** @internal */
export function pvoPositional(
  startIdx: number,
  endIdx: number,
  inVolume: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PVO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PVO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('PVO', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('PVO', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('PVO', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PVO', startIdx, endIdx);
  }
  const guardLookback = pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('PVO', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('PVO', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('PVO', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inVolumeF64 = float64(inVolume);
  let inVolumeBody = inVolumeF64;
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('PVO', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = pvoImpl(core, startIdx, endIdx, inVolumeBody, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PVO', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Percentage Volume Oscillator: a variation of the [Percentage Price
 * Oscillator](https://ta-lib.org/functions/ppo) (PPO, created by Gerald Appel)
 * applied to the **volume** series instead of price. It is the difference between
 * a fast and slow moving average of volume, expressed as a percentage of the slow
 * MA. Positive when short-term volume is above its longer-term average (rising
 * participation), negative when below. The default periods (12, 26) match MACD and
 * PPO.
 *
 * Formula and more info at
 * [ta-lib.org/functions/pvo](https://ta-lib.org/functions/pvo).
 *
 * **Notes**
 * - `maType` applies to both the fast and slow moving average. `MAType.MAMA`
 *   ignores its period argument, so with `maType = MAType.MAMA` the fast and slow
 *   MAs are identical, making the numerator — and therefore the output — zero at
 *   every bar.
 * - If the slow period is set smaller than the fast period, the two are swapped,
 *   as in `MACD`.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link pvoLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `volume`: Volume of
 *   each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link PvoOptions}.
 * @returns `begIdx` and the values; see {@link PvoResult}. Each output is a view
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
 * import { MAType, pvo } from 'ta-lib';
 *
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = pvo({ volume }, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   maType: MAType.EMA,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 */
export function pvo(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: PvoOptions): PvoResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('PVO', 'prices', prices);
  }
  const o = pvoOptionsOf('PVO', options);
  if (o.endIdx === undefined) {
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('PVO', 'prices.volume', prices.volume);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('PVO', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.volume.length - 1 : o.endIdx;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PVO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PVO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('PVO', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('PVO', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('PVO', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PVO', startIdx, endIdx);
  }
  const guardLookback = pvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('PVO', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('PVO', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('PVO', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(0, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('PVO', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = pvoImpl(core, startIdx, endIdx, inVolumeBody, optInFastPeriod, optInSlowPeriod, optInMAType, outBegIdx, outNBElement, outReal);
  returnInput(0, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PVO', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
