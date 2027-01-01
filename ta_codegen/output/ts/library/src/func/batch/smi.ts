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
 *  082026 MF,CC  Initial version (#238).
 *  082326 MF,CC  Fix #253. Test the smoothed range exactly instead of against
 *                the fixed TA_IS_ZERO band, which zeroed the oscillator for
 *                any instrument quoted small enough to fall under it.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  0 once the denominator decays below the smallest normal double
 *                (#633).
 *  122926 MF,CC  Block-scan the batch window extremes past the warm-up, except
 *                where smi_ALT1 keeps the rescan.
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
import { PARAM_RANGES, smiLookbackPositional, smiOptionsOf } from '../shared/smi.ts';
import type { SmiOptions, SmiResult, smiLookback } from '../shared/smi.ts';

/* Using smi_ALT1 for TA_ALT={BATCH,TS} */

/** @internal */
export function smiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outSMI: Float64Array,
  outSMISignal: Float64Array,
): RetCode {
  let kSlow = 0;
  let kFast = 0;
  let kSignal = 0;
  let betaSlow = 0;
  let betaFast = 0;
  let betaSignal = 0;
  let highest = 0;
  let lowest = 0;
  let tmp = 0;
  let emaSlowNum = 0;
  let emaFastNum = 0;
  let emaSlowDen = 0;
  let emaFastDen = 0;
  let sumSlowNum = 0;
  let sumSlowDen = 0;
  let sumFastNum = 0;
  let sumFastDen = 0;
  let sumSignal = 0;
  let num = 0;
  let den = 0;
  let halfDen = 0;
  let smiValue = 0;
  let prevSignal = 0;
  let lookbackTotal = 0;
  let lookbackSlow = 0;
  let lookbackFast = 0;
  let today = 0;
  let trailingIdx = 0;
  let highestIdx = 0;
  let lowestIdx = 0;
  let i = 0;
  let outIdx = 0;
  let nBar = 0;
  let nFast = 0;
  let nSignal = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 13;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 2;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 25;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outSMI === outSMISignal)) {
    return RetCode.BAD_PARAM;
  }
  /* Declared Num, Num, Den, Den: the stream state keeps this order, and with
   * each stage's pair adjacent gcc 13 packs the steps two by two and then
   * reads 16 bytes across two of its own stores, which cannot be forwarded.
   */
  lookbackTotal = smiLookbackPositional(optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  /* Blau's pipeline in one pass. A composed form is not available: the
   * streaming producer model carries exactly one intermediate series
   * and SMI has two, the numerator and the denominator, which must be smoothed
   * separately before they are divided.
   *
   * Each of the three stages seeds the way ema.c does -- by default a simple
   * average of that stage's first 'period' inputs -- so the result
   * agrees, to rounding, with TA_MAX + TA_MIN then four TA_EMA calls. The stage
   * boundaries below are the callee LOOKBACKS, not (period-1), so that a warm
   * TA_SetUnstablePeriod(TA_FUNC_UNST_EMA) folds in: each stage then seeds
   * from the values its predecessor would have published, exactly as the
   * composed form does. The seed sums accumulate from 0.0 in production
   * order; do not reorder or fuse them (0.0+x is not x for x=-0.0).
   */
  betaSlow = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  kSlow = 1.0 - betaSlow;
  if (betaSlow < 0.5) {
    betaSlow = 1.0 - kSlow;
  }
  betaFast = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  kFast = 1.0 - betaFast;
  if (betaFast < 0.5) {
    betaFast = 1.0 - kFast;
  }
  betaSignal = (optInSignalPeriod - 1) / (optInSignalPeriod + 1);
  kSignal = 1.0 - betaSignal;
  if (betaSignal < 0.5) {
    betaSignal = 1.0 - kSignal;
  }
  lookbackSlow = emaLookbackPositional(optInSlowPeriod, core);
  lookbackFast = emaLookbackPositional(optInFastPeriod, core);
  emaSlowNum = 0.0;
  emaSlowDen = 0.0;
  emaFastNum = 0.0;
  emaFastDen = 0.0;
  prevSignal = 0.0;
  smiValue = 0.0;
  sumSlowNum = 0.0;
  sumSlowDen = 0.0;
  sumFastNum = 0.0;
  sumFastDen = 0.0;
  sumSignal = 0.0;
  highest = 0.0;
  lowest = 0.0;
  highestIdx = -1;
  lowestIdx = -1;
  /* The first-bar seed does not move with startIdx: the slow EMA starts on
   * the first full window, each later stage on its feeder's value where the
   * default seeds it.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    trailingIdx = 0;
    today = optInTimePeriod - 1;
    nBar = 0;
    while (today <= startIdx) {
      /* Set the lowest low */
      tmp = inLow[today];
      if (lowestIdx < trailingIdx) {
        lowestIdx = trailingIdx;
        lowest = inLow[lowestIdx];
        i = lowestIdx;
        while (++i <= today) {
          tmp = inLow[i];
          if (tmp < lowest) {
            lowestIdx = i;
            lowest = tmp;
          }
        }
      } else if (tmp <= lowest) {
        lowestIdx = today;
        lowest = tmp;
      }
      /* Set the highest high */
      tmp = inHigh[today];
      if (highestIdx < trailingIdx) {
        highestIdx = trailingIdx;
        highest = inHigh[highestIdx];
        i = highestIdx;
        while (++i <= today) {
          tmp = inHigh[i];
          if (tmp > highest) {
            highestIdx = i;
            highest = tmp;
          }
        }
      } else if (tmp >= highest) {
        highestIdx = today;
        highest = tmp;
      }
      den = highest - lowest;
      num = inClose[today] - (highest + lowest) * 0.5;
      if (nBar === 0) {
        emaSlowNum = num;
        emaSlowDen = den;
      } else {
        {
          const _a: number = betaSlow, _b: number = emaSlowNum, _c: number = kSlow * num;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaSlowNum = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        {
          const _a: number = betaSlow, _b: number = emaSlowDen, _c: number = kSlow * den;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaSlowDen = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      if (nBar >= startIdx - lookbackTotal + lookbackSlow) {
        if (nBar === startIdx - lookbackTotal + lookbackSlow) {
          emaFastNum = emaSlowNum;
          emaFastDen = emaSlowDen;
        } else {
          {
            const _a: number = betaFast, _b: number = emaFastNum, _c: number = kFast * emaSlowNum;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaFastNum = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
          {
            const _a: number = betaFast, _b: number = emaFastDen, _c: number = kFast * emaSlowDen;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaFastDen = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
      if (nBar >= startIdx - lookbackTotal + lookbackSlow + lookbackFast) {
        halfDen = 0.5 * emaFastDen;
        if (halfDen >= 2.2250738585072014e-308) {
          smiValue = 100.0 * emaFastNum / halfDen;
        } else {
          smiValue = 0.0;
        }
        if (nBar === startIdx - lookbackTotal + lookbackSlow + lookbackFast) {
          prevSignal = smiValue;
        } else {
          {
            const _a: number = betaSignal, _b: number = prevSignal, _c: number = kSignal * smiValue;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            prevSignal = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
      nBar = nBar + 1;
      trailingIdx = trailingIdx + 1;
      today = today + 1;
    }
  } else {
    /* The first bar carrying a full high/low window. */
    trailingIdx = startIdx - lookbackTotal;
    today = trailingIdx + (optInTimePeriod - 1);
    nBar = 0;
    /* Warm-up. Runs through startIdx inclusive: the last pass here is the one
     * that completes the signal seed, so it produces the first output pair.
     */
    while (today <= startIdx) {
      /* Set the lowest low */
      tmp = inLow[today];
      if (lowestIdx < trailingIdx) {
        lowestIdx = trailingIdx;
        lowest = inLow[lowestIdx];
        i = lowestIdx;
        while (++i <= today) {
          tmp = inLow[i];
          if (tmp < lowest) {
            lowestIdx = i;
            lowest = tmp;
          }
        }
      } else if (tmp <= lowest) {
        lowestIdx = today;
        lowest = tmp;
      }
      /* Set the highest high */
      tmp = inHigh[today];
      if (highestIdx < trailingIdx) {
        highestIdx = trailingIdx;
        highest = inHigh[highestIdx];
        i = highestIdx;
        while (++i <= today) {
          tmp = inHigh[i];
          if (tmp > highest) {
            highestIdx = i;
            highest = tmp;
          }
        }
      } else if (tmp >= highest) {
        highestIdx = today;
        highest = tmp;
      }
      den = highest - lowest;
      num = inClose[today] - (highest + lowest) * 0.5;
      /* Stage 1: the slow EMA, over the raw momentum. */
      if (nBar < optInSlowPeriod) {
        sumSlowNum = sumSlowNum + num;
        sumSlowDen = sumSlowDen + den;
        if (nBar === optInSlowPeriod - 1) {
          emaSlowNum = sumSlowNum / optInSlowPeriod;
          emaSlowDen = sumSlowDen / optInSlowPeriod;
        }
      } else {
        {
          const _a: number = betaSlow, _b: number = emaSlowNum, _c: number = kSlow * num;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaSlowNum = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        {
          const _a: number = betaSlow, _b: number = emaSlowDen, _c: number = kSlow * den;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaSlowDen = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      /* Stage 2: the fast EMA, over what stage 1 publishes.
       *
       * The stage counters are compared BEFORE they are subtracted, never
       * after. Writing this as `nFast = nBar - lookbackSlow; if( nFast >= 0 )`
       * is correct in C, where the counters are signed, and broken everywhere
       * else: the Rust backend renders them as `usize`, so the subtraction
       * underflows for the first lookbackSlow bars -- a panic in a debug build
       * and a wrap in release. It would also be invisible to the cross-language
       * gate, which runs release servers at unstable period 0, where the branch
       * the wrap wrongly takes happens to be a no-op because both accumulators
       * are still 0.0.
       */
      if (nBar >= lookbackSlow) {
        nFast = nBar - lookbackSlow;
        if (nFast < optInFastPeriod) {
          sumFastNum = sumFastNum + emaSlowNum;
          sumFastDen = sumFastDen + emaSlowDen;
          if (nFast === optInFastPeriod - 1) {
            emaFastNum = sumFastNum / optInFastPeriod;
            emaFastDen = sumFastDen / optInFastPeriod;
          }
        } else {
          {
            const _a: number = betaFast, _b: number = emaFastNum, _c: number = kFast * emaSlowNum;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaFastNum = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
          {
            const _a: number = betaFast, _b: number = emaFastDen, _c: number = kFast * emaSlowDen;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaFastDen = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
      /* Stage 3: the SMI line, then the signal EMA over it. */
      if (nBar >= lookbackSlow + lookbackFast) {
        nSignal = nBar - lookbackSlow - lookbackFast;
        halfDen = 0.5 * emaFastDen;
        if (halfDen >= 2.2250738585072014e-308) {
          smiValue = 100.0 * emaFastNum / halfDen;
        } else {
          smiValue = 0.0;
        }
        if (nSignal < optInSignalPeriod) {
          sumSignal = sumSignal + smiValue;
          if (nSignal === optInSignalPeriod - 1) {
            prevSignal = sumSignal / optInSignalPeriod;
          }
        } else {
          {
            const _a: number = betaSignal, _b: number = prevSignal, _c: number = kSignal * smiValue;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            prevSignal = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
      nBar = nBar + 1;
      trailingIdx = trailingIdx + 1;
      today = today + 1;
    }
  }
  outSMI[0] = smiValue;
  outSMISignal[0] = prevSignal;
  outIdx = 1;
  /* Stable zone. Every stage is a pure recursion from here on. */
  while (today <= endIdx) {
    /* Set the lowest low */
    tmp = inLow[today];
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inLow[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmp = inLow[i];
        if (tmp < lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = today;
      lowest = tmp;
    }
    /* Set the highest high */
    tmp = inHigh[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inHigh[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmp = inHigh[i];
        if (tmp > highest) {
          highestIdx = i;
          highest = tmp;
        }
      }
    } else if (tmp >= highest) {
      highestIdx = today;
      highest = tmp;
    }
    den = highest - lowest;
    num = inClose[today] - (highest + lowest) * 0.5;
    {
      const _a: number = betaSlow, _b: number = emaSlowNum, _c: number = kSlow * num;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaSlowNum = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSlow, _b: number = emaSlowDen, _c: number = kSlow * den;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaSlowDen = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaFast, _b: number = emaFastNum, _c: number = kFast * emaSlowNum;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaFastNum = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaFast, _b: number = emaFastDen, _c: number = kFast * emaSlowDen;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaFastDen = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* A denominator of zero means every range that reached it was zero, and
     * so is num: 0/0, reported as the neutral 0.0 by the CCI (#7) and IMI
     * (#112) convention. The test is against the smallest normal double, not
     * a band: the range carries the quote unit, and TA_IS_ZERO zeroes the
     * oscillator for any instrument quoted below it (issue #253). Not
     * against 0 either: in a flat run both EMAs only decay, and on their
     * subnormal floor the quotient is rounding noise, up to +/-200.
     */
    halfDen = 0.5 * emaFastDen;
    if (halfDen >= 2.2250738585072014e-308) {
      smiValue = 100.0 * emaFastNum / halfDen;
    } else {
      smiValue = 0.0;
    }
    {
      const _a: number = betaSignal, _b: number = prevSignal, _c: number = kSignal * smiValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevSignal = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outSMI[outIdx] = smiValue;
    outSMISignal[outIdx] = prevSignal;
    outIdx = outIdx + 1;
    trailingIdx = trailingIdx + 1;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function smiPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outSMI: Float64Array,
  outSMISignal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SMI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SMI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SMI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('SMI', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('SMI', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('SMI', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SMI', startIdx, endIdx);
  }
  const guardLookback = smiLookbackPositional(optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SMI', PARAM_RANGES, optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SMI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SMI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('SMI', 'prices.close', inClose, guardInLen);
  }
  if (!(outSMI instanceof Float64Array && outSMI.length >= guardOutLen && outSMI.length > 0 && Number.isInteger(outSMI.length))) {
    requireOutput('SMI', 'outSmi', outSMI, guardOutLen, Float64Array);
  }
  if (!(outSMISignal instanceof Float64Array && outSMISignal.length >= guardOutLen && outSMISignal.length > 0 && Number.isInteger(outSMISignal.length))) {
    requireOutput('SMI', 'outSmiSignal', outSMISignal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outSMI !== inHighF64 && overlaps(outSMI, inHighF64)) {
    if (overlapsPartly(outSMI, inHighF64)) {
      throw sharedMemory('SMI', 'outSmi', 'prices.high');
    }
    inHighBody = outSMI;
  }
  if (outSMI !== inLowF64 && overlaps(outSMI, inLowF64)) {
    if (overlapsPartly(outSMI, inLowF64)) {
      throw sharedMemory('SMI', 'outSmi', 'prices.low');
    }
    inLowBody = outSMI;
  }
  if (outSMI !== inCloseF64 && overlaps(outSMI, inCloseF64)) {
    if (overlapsPartly(outSMI, inCloseF64)) {
      throw sharedMemory('SMI', 'outSmi', 'prices.close');
    }
    inCloseBody = outSMI;
  }
  if (outSMISignal !== inHighF64 && overlaps(outSMISignal, inHighF64)) {
    if (overlapsPartly(outSMISignal, inHighF64)) {
      throw sharedMemory('SMI', 'outSmiSignal', 'prices.high');
    }
    inHighBody = outSMISignal;
  }
  if (outSMISignal !== inLowF64 && overlaps(outSMISignal, inLowF64)) {
    if (overlapsPartly(outSMISignal, inLowF64)) {
      throw sharedMemory('SMI', 'outSmiSignal', 'prices.low');
    }
    inLowBody = outSMISignal;
  }
  if (outSMISignal !== inCloseF64 && overlaps(outSMISignal, inCloseF64)) {
    if (overlapsPartly(outSMISignal, inCloseF64)) {
      throw sharedMemory('SMI', 'outSmiSignal', 'prices.close');
    }
    inCloseBody = outSMISignal;
  }
  if (overlaps(outSMI, outSMISignal)) {
    throw sharedMemory('SMI', 'outSmi', 'outSmiSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = smiImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outSMI, outSMISignal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SMI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Stochastic Momentum Index: where the close sits relative to the **midpoint** of
 * the recent high/low range, double-smoothed. Lane's stochastic measures the close
 * against the bottom of the range; Blau measures it against the middle, then
 * smooths numerator and denominator separately with two exponential averages
 * before dividing, which is what buys the low-lag, smooth-contoured curve. The
 * result runs -100 to +100 rather than 0 to 100, so the zero line is the
 * reference: positive means the close is above the midpoint of its range, negative
 * below. Extreme readings mark overbought and oversold conditions, and crossings
 * of the signal line are the usual trade trigger.
 *
 * Formula and more info at
 * [ta-lib.org/functions/smi](https://ta-lib.org/functions/smi).
 *
 * **Notes**
 * - A window whose bars are all flat (every high equal to its low) leaves both the
 *   numerator and the denominator at zero. Rather than divide, SMI emits 0 there,
 *   its neutral value, as CCI and IMI emit theirs. Some implementations divide
 *   unguarded and return a non-finite value.
 * - Each exponential average is seeded with a simple average of its own first
 *   inputs, the same seeding TA-Lib's EMA uses, so the first published values
 *   converge toward an unlimited-history result rather than reproducing it
 *   exactly. `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)` discards more of
 *   that warm-up. Implementations seeding from a single first sample — Tulip among
 *   them — differ over the transient and agree once it decays. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
 * - One output range covers both outputs, so the SMI values consumed by the signal
 *   line's own warm-up are not published.
 *
 * `outSmi[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link smiLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series. `close`: Close price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SmiOptions}.
 * @returns `begIdx` and the values; see {@link SmiResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type, two buffers sharing memory
 *   or a buffer sharing memory with a `Float64Array` input it is not. Checked before
 *   anything is written.
 *
 * @example
 * ```ts
 * import { smi } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outSmi, outSmiSignal } = smi({ high, low, close }, {
 *   timePeriod: 13,
 *   fastPeriod: 2,
 *   slowPeriod: 25,
 *   signalPeriod: 9,
 * });
 * console.log(outSmi.length + ' values from bar ' + begIdx + ':');
 * console.log('outSmi = [' + outSmi[0]?.toFixed(4) + ', ..., ' + outSmi[outSmi.length - 1]?.toFixed(4) + ']');
 * console.log('outSmiSignal = [' + outSmiSignal[0]?.toFixed(4) + ', ..., ' + outSmiSignal[outSmiSignal.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stoch`](https://ta-lib.org/functions/stoch)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 * @see [`willr`](https://ta-lib.org/functions/willr)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 */
export function smi(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SmiOptions): SmiResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('SMI', 'prices', prices);
  }
  const o = smiOptionsOf('SMI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('SMI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('SMI', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('SMI', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SMI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outSMIArg = o.outSmi;
  const outSMISignalArg = o.outSmiSignal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SMI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SMI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SMI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('SMI', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('SMI', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('SMI', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SMI', startIdx, endIdx);
  }
  const guardLookback = smiLookbackPositional(optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SMI', PARAM_RANGES, optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SMI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SMI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('SMI', 'prices.close', inClose, guardInLen);
  }
  if (outSMIArg !== undefined && !(outSMIArg instanceof Float64Array && outSMIArg.length >= guardOutLen && outSMIArg.length > 0 && Number.isInteger(outSMIArg.length))) {
    requireOutput('SMI', 'outSmi', outSMIArg, guardOutLen, Float64Array);
  }
  if (outSMISignalArg !== undefined && !(outSMISignalArg instanceof Float64Array && outSMISignalArg.length >= guardOutLen && outSMISignalArg.length > 0 && Number.isInteger(outSMISignalArg.length))) {
    requireOutput('SMI', 'outSmiSignal', outSMISignalArg, guardOutLen, Float64Array);
  }
  const outSMI = outSMIArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSMIArg;
  const outSMISignal = outSMISignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSMISignalArg;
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
  if (outSMIArg !== undefined && inHighF64 === inHigh && outSMI !== inHighF64 && overlaps(outSMI, inHighF64)) {
    if (overlapsPartly(outSMI, inHighF64)) {
      throw sharedMemory('SMI', 'outSmi', 'prices.high');
    }
    inHighBody = outSMI;
  }
  if (outSMIArg !== undefined && inLowF64 === inLow && outSMI !== inLowF64 && overlaps(outSMI, inLowF64)) {
    if (overlapsPartly(outSMI, inLowF64)) {
      throw sharedMemory('SMI', 'outSmi', 'prices.low');
    }
    inLowBody = outSMI;
  }
  if (outSMIArg !== undefined && inCloseF64 === inClose && outSMI !== inCloseF64 && overlaps(outSMI, inCloseF64)) {
    if (overlapsPartly(outSMI, inCloseF64)) {
      throw sharedMemory('SMI', 'outSmi', 'prices.close');
    }
    inCloseBody = outSMI;
  }
  if (outSMISignalArg !== undefined && inHighF64 === inHigh && outSMISignal !== inHighF64 && overlaps(outSMISignal, inHighF64)) {
    if (overlapsPartly(outSMISignal, inHighF64)) {
      throw sharedMemory('SMI', 'outSmiSignal', 'prices.high');
    }
    inHighBody = outSMISignal;
  }
  if (outSMISignalArg !== undefined && inLowF64 === inLow && outSMISignal !== inLowF64 && overlaps(outSMISignal, inLowF64)) {
    if (overlapsPartly(outSMISignal, inLowF64)) {
      throw sharedMemory('SMI', 'outSmiSignal', 'prices.low');
    }
    inLowBody = outSMISignal;
  }
  if (outSMISignalArg !== undefined && inCloseF64 === inClose && outSMISignal !== inCloseF64 && overlaps(outSMISignal, inCloseF64)) {
    if (overlapsPartly(outSMISignal, inCloseF64)) {
      throw sharedMemory('SMI', 'outSmiSignal', 'prices.close');
    }
    inCloseBody = outSMISignal;
  }
  if (outSMIArg !== undefined && outSMISignalArg !== undefined && overlaps(outSMI, outSMISignal)) {
    throw sharedMemory('SMI', 'outSmi', 'outSmiSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = smiImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outSMI, outSMISignal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SMI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outSmi: count === outSMI.length ? outSMI : outSMI.subarray(0, count), outSmiSignal: count === outSMISignal.length ? outSMISignal : outSMISignal.subarray(0, count) };
}
