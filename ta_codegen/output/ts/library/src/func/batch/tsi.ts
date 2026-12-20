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
 *  090426 MF,CC  First version (#360).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  0 once the denominator decays below the smallest normal double
 *                (#633).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, tsiLookbackPositional, tsiOptionsOf } from '../shared/tsi.ts';
import type { TsiOptions, TsiResult, tsiLookback } from '../shared/tsi.ts';

/** @internal */
export function tsiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let kFirst = 0;
  let kSecond = 0;
  let betaFirst = 0;
  let betaSecond = 0;
  let emaFirstNum = 0;
  let emaFirstDen = 0;
  let emaSecondNum = 0;
  let emaSecondDen = 0;
  let sumFirstNum = 0;
  let sumFirstDen = 0;
  let sumSecondNum = 0;
  let sumSecondDen = 0;
  let prevClose = 0;
  let mom = 0;
  let absMom = 0;
  let tsiValue = 0;
  let lookbackTotal = 0;
  let lookbackFirst = 0;
  let today = 0;
  let outIdx = 0;
  let nBar = 0;
  let nSecond = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFirstPeriod === Core.INTEGER_DEFAULT) {
    optInFirstPeriod = 25;
  } else if (optInFirstPeriod < 2 || optInFirstPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSecondPeriod === Core.INTEGER_DEFAULT) {
    optInSecondPeriod = 13;
  } else if (optInSecondPeriod < 2 || optInSecondPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = tsiLookbackPositional(optInFirstPeriod, optInSecondPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  /* Blau's double smoothing in one pass: the signed momentum and its
   * magnitude are carried through the same two EMA stages, then divided.
   *
   * Each stage seeds the way ema.c does -- by default a simple average of that
   * stage's first 'period' inputs -- so the result is bit-identical to
   * TA_MOM(1) followed by two TA_EMA calls on each chain. The stage boundary below is
   * the callee LOOKBACK, not (period-1), so that a warm
   * TA_SetUnstablePeriod(TA_FUNC_UNST_EMA) folds in: the second stage then
   * seeds from the values the first would have published. The seed sums
   * accumulate from 0.0 in production order and the recurrence is
   * k*x + beta*prev with ema.c's k and beta; do
   * not reorder or fuse them (0.0+x is not x for x=-0.0). That order IS the
   * bit-exactness contract against the composed reference.
   *
   * prevClose is carried in a scalar rather than re-read from inReal[t-1]
   * because outReal may alias inReal: the slot holding close[t-1] may already
   * hold an output written a bar earlier.
   */
  betaFirst = (optInFirstPeriod - 1) / (optInFirstPeriod + 1);
  kFirst = 1.0 - betaFirst;
  if (betaFirst < 0.5) {
    betaFirst = 1.0 - kFirst;
  }
  betaSecond = (optInSecondPeriod - 1) / (optInSecondPeriod + 1);
  kSecond = 1.0 - betaSecond;
  if (betaSecond < 0.5) {
    betaSecond = 1.0 - kSecond;
  }
  lookbackFirst = emaLookbackPositional(optInFirstPeriod, core);
  emaFirstNum = 0.0;
  emaFirstDen = 0.0;
  emaSecondNum = 0.0;
  emaSecondDen = 0.0;
  sumFirstNum = 0.0;
  sumFirstDen = 0.0;
  sumSecondNum = 0.0;
  sumSecondDen = 0.0;
  /* The first-bar seed does not move with startIdx: stage 1 starts on the
   * first change, stage 2 on stage 1's value where the default seeds it.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevClose = inReal[0];
    today = 1;
    nBar = 0;
    while (today <= startIdx) {
      mom = inReal[today] - prevClose;
      prevClose = inReal[today];
      absMom = Math.abs(mom);
      if (nBar === 0) {
        emaFirstNum = mom;
        emaFirstDen = absMom;
      } else {
        {
          const _a: number = betaFirst, _b: number = emaFirstNum, _c: number = kFirst * mom;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaFirstNum = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        {
          const _a: number = betaFirst, _b: number = emaFirstDen, _c: number = kFirst * absMom;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaFirstDen = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      if (nBar >= startIdx - lookbackTotal + lookbackFirst) {
        if (nBar === startIdx - lookbackTotal + lookbackFirst) {
          emaSecondNum = emaFirstNum;
          emaSecondDen = emaFirstDen;
        } else {
          {
            const _a: number = betaSecond, _b: number = emaSecondNum, _c: number = kSecond * emaFirstNum;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaSecondNum = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
          {
            const _a: number = betaSecond, _b: number = emaSecondDen, _c: number = kSecond * emaFirstDen;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaSecondDen = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
      nBar = nBar + 1;
      today = today + 1;
    }
  } else {
    /* The first bar carrying a close-to-close change. */
    today = startIdx - lookbackTotal + 1;
    prevClose = inReal[today - 1];
    nBar = 0;
    /* Warm-up. Runs through startIdx inclusive: the last pass here completes
     * the second stage's seed, so it produces the first output.
     */
    while (today <= startIdx) {
      mom = inReal[today] - prevClose;
      prevClose = inReal[today];
      absMom = Math.abs(mom);
      /* Stage 1: the first EMA, over the raw momentum and its magnitude. */
      if (nBar < optInFirstPeriod) {
        sumFirstNum = sumFirstNum + mom;
        sumFirstDen = sumFirstDen + absMom;
        if (nBar === optInFirstPeriod - 1) {
          emaFirstNum = sumFirstNum / optInFirstPeriod;
          emaFirstDen = sumFirstDen / optInFirstPeriod;
        }
      } else {
        {
          const _a: number = betaFirst, _b: number = emaFirstNum, _c: number = kFirst * mom;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaFirstNum = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        {
          const _a: number = betaFirst, _b: number = emaFirstDen, _c: number = kFirst * absMom;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          emaFirstDen = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      /* Stage 2: the second EMA, over what stage 1 publishes.
       *
       * The stage counter is compared BEFORE it is subtracted, never after.
       * Writing this as `nSecond = nBar - lookbackFirst; if( nSecond >= 0 )`
       * is correct in C, where the counters are signed, and broken everywhere
       * else: the Rust backend renders them as usize, so the subtraction
       * underflows for the first lookbackFirst bars -- a panic in a debug
       * build and a wrap in release. It would also be invisible to the
       * cross-language gate, which runs release servers at unstable period 0,
       * where the branch the wrap wrongly takes happens to be a no-op because
       * both accumulators are still 0.0. smi.c states the same rule.
       */
      if (nBar >= lookbackFirst) {
        nSecond = nBar - lookbackFirst;
        if (nSecond < optInSecondPeriod) {
          sumSecondNum = sumSecondNum + emaFirstNum;
          sumSecondDen = sumSecondDen + emaFirstDen;
          if (nSecond === optInSecondPeriod - 1) {
            emaSecondNum = sumSecondNum / optInSecondPeriod;
            emaSecondDen = sumSecondDen / optInSecondPeriod;
          }
        } else {
          {
            const _a: number = betaSecond, _b: number = emaSecondNum, _c: number = kSecond * emaFirstNum;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaSecondNum = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
          {
            const _a: number = betaSecond, _b: number = emaSecondDen, _c: number = kSecond * emaFirstDen;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            emaSecondDen = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
      nBar = nBar + 1;
      today = today + 1;
    }
  }
  /* A denominator of zero means every change that reached it was zero, and
   * so is the numerator: 0/0, reported as the neutral 0.0 by the CCI (#7) and
   * IMI (#112) convention. The test is against the smallest normal double,
   * not a band: a price change carries the quote unit, and TA_IS_ZERO zeroes
   * the oscillator for any instrument quoted below it (issue #253). Not
   * against 0 either: in a flat run both EMAs only decay, and on their
   * subnormal floor the quotient is rounding noise.
   */
  if (emaSecondDen >= 2.2250738585072014e-308) {
    tsiValue = 100.0 * emaSecondNum / emaSecondDen;
  } else {
    tsiValue = 0.0;
  }
  outReal[0] = tsiValue;
  outIdx = 1;
  /* Stable zone. Both stages are a pure recursion from here on. */
  while (today <= endIdx) {
    mom = inReal[today] - prevClose;
    prevClose = inReal[today];
    absMom = Math.abs(mom);
    {
      const _a: number = betaFirst, _b: number = emaFirstNum, _c: number = kFirst * mom;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaFirstNum = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaFirst, _b: number = emaFirstDen, _c: number = kFirst * absMom;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaFirstDen = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSecond, _b: number = emaSecondNum, _c: number = kSecond * emaFirstNum;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaSecondNum = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSecond, _b: number = emaSecondDen, _c: number = kSecond * emaFirstDen;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaSecondDen = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    if (emaSecondDen >= 2.2250738585072014e-308) {
      tsiValue = 100.0 * emaSecondNum / emaSecondDen;
    } else {
      tsiValue = 0.0;
    }
    outReal[outIdx] = tsiValue;
    outIdx = outIdx + 1;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function tsiPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInFirstPeriod: number,
  optInSecondPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('TSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('TSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFirstPeriod !== 'number' || (optInFirstPeriod | 0) !== optInFirstPeriod) {
    optInFirstPeriod = requireInt32('TSI', 'firstPeriod', optInFirstPeriod);
  }
  if (optInFirstPeriod === 0) {
    optInFirstPeriod = 0;
  }
  if (typeof optInSecondPeriod !== 'number' || (optInSecondPeriod | 0) !== optInSecondPeriod) {
    optInSecondPeriod = requireInt32('TSI', 'secondPeriod', optInSecondPeriod);
  }
  if (optInSecondPeriod === 0) {
    optInSecondPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('TSI', startIdx, endIdx);
  }
  const guardLookback = tsiLookbackPositional(optInFirstPeriod, optInSecondPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TSI', PARAM_RANGES, optInFirstPeriod, optInSecondPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('TSI', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('TSI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('TSI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = tsiImpl(core, startIdx, endIdx, inRealBody, optInFirstPeriod, optInSecondPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TSI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * True Strength Index: William Blau's double-smoothed momentum oscillator. The
 * one-bar price change is smoothed twice with exponential averages, and the same
 * pair of averages is applied to the magnitude of that change; the ratio of the
 * two is scaled by 100. Dividing the smoothed signed momentum by the smoothed
 * absolute momentum normalises the reading, so the result is bounded by -100 and
 * +100 and comparable across instruments. The double smoothing is what separates
 * it from a raw momentum plot: the curve is smooth enough to read while keeping
 * far less lag than a single average of the same total length. Zero is the
 * reference line — positive means the smoothed momentum is net upward, negative
 * net downward — and its crossings are the usual trade trigger. Extreme readings
 * mark overbought and oversold conditions, and divergence against price is the
 * classic Blau reading. A signal line is not part of the output; apply `EMA` to
 * `outReal` to obtain one, since no source agrees on its period.
 *
 * Formula and more info at
 * [ta-lib.org/functions/tsi](https://ta-lib.org/functions/tsi).
 *
 * **Notes**
 * - An input whose every change is exactly zero leaves both the numerator and the
 *   denominator at zero. Rather than divide, TSI emits 0 there, its neutral value,
 *   as CCI and IMI emit theirs. Some implementations divide unguarded and return a
 *   non-finite value.
 * - Each exponential average is seeded with a simple average of its own first
 *   inputs, the same seeding TA-Lib's EMA uses, so the first published values
 *   converge toward an unlimited-history result rather than reproducing it
 *   exactly. `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)` discards more of
 *   that warm-up. Implementations seeding from a single first sample —
 *   trading-signals among them — differ over the transient and agree once it
 *   decays. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
 * - The parameters are named by the order they are applied in, not fast and slow.
 *   Blau's published pair applies the longer average first, the inverse of the
 *   differenced fast/slow pairs elsewhere in the library, so swapping them
 *   silently returns a different indicator with the same lookback.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link tsiLookback} is a success with empty outputs.
 *
 * @param real - Source price/value series, canonically the close.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link TsiOptions}.
 * @returns `begIdx` and the values; see {@link TsiResult}. Each output is a view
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
 * import { tsi } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = tsi(series, { firstPeriod: 25, secondPeriod: 13 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`smi`](https://ta-lib.org/functions/smi)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`cmo`](https://ta-lib.org/functions/cmo)
 * @see [`rsi`](https://ta-lib.org/functions/rsi)
 */
export function tsi(real: ArrayLike<number>, options?: TsiOptions): TsiResult {
  const o = tsiOptionsOf('TSI', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('TSI', 'real', real);
    }
  }
  let optInFirstPeriod = orDefault(o.firstPeriod, Core.INTEGER_DEFAULT);
  let optInSecondPeriod = orDefault(o.secondPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TSI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('TSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('TSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFirstPeriod !== 'number' || (optInFirstPeriod | 0) !== optInFirstPeriod) {
    optInFirstPeriod = requireInt32('TSI', 'firstPeriod', optInFirstPeriod);
  }
  if (optInFirstPeriod === 0) {
    optInFirstPeriod = 0;
  }
  if (typeof optInSecondPeriod !== 'number' || (optInSecondPeriod | 0) !== optInSecondPeriod) {
    optInSecondPeriod = requireInt32('TSI', 'secondPeriod', optInSecondPeriod);
  }
  if (optInSecondPeriod === 0) {
    optInSecondPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('TSI', startIdx, endIdx);
  }
  const guardLookback = tsiLookbackPositional(optInFirstPeriod, optInSecondPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TSI', PARAM_RANGES, optInFirstPeriod, optInSecondPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('TSI', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('TSI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('TSI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = tsiImpl(core, startIdx, endIdx, inRealBody, optInFirstPeriod, optInSecondPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TSI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
