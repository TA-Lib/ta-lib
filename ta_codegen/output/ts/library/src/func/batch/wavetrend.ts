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
 *  100626 KL,CC  Initial version (#476).
 *  101126 MF,CC  The EMA betas stay as the divide wrote them above a
 *                period of 2. The fixpoint test waits for a seeded
 *                average.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122226 MF,CC  Fix #690. Faster: the last two averages carried unscaled.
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
import { PARAM_RANGES, wavetrendLookbackPositional, wavetrendOptionsOf } from '../shared/wavetrend.ts';
import type { WavetrendOptions, WavetrendResult, wavetrendLookback } from '../shared/wavetrend.ts';

let wavetrend_wtBuffer_slot: Float64Array | null = null;

/** @internal */
export function wavetrendImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outWT1: Float64Array,
  outWT2: Float64Array,
): RetCode {
  let k1 = 0;
  let beta1 = 0;
  let k2 = 0;
  let beta2 = 0;
  let devScale = 0;
  let wt1Sum = 0;
  let ap = 0;
  let esa = 0;
  let dev = 0;
  let d = 0;
  let ci = 0;
  let wt1 = 0;
  let prevAp = 0;
  let prevEsa = 0;
  let num = 0;
  let scaledDev = 0;
  let sumEsa = 0;
  let sumD = 0;
  let sumCi = 0;
  let sumSignal = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let lookbackTotal = 0;
  let lookbackChannel = 0;
  let lookbackAverage = 0;
  let today = 0;
  let outIdx = 0;
  let j = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
  let nAp = 0;
  let nDev = 0;
  let nCi = 0;
  let wtBuffer!: Float64Array;
  let wtBuffer_Idx = 0;
  let maxIdx_wtBuffer = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInChannelPeriod === Core.INTEGER_DEFAULT) {
    optInChannelPeriod = 10;
  } else if (optInChannelPeriod < 2 || optInChannelPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAveragePeriod === Core.INTEGER_DEFAULT) {
    optInAveragePeriod = 21;
  } else if (optInAveragePeriod < 1 || optInAveragePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 4;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outWT1 === outWT2)) {
    return RetCode.BAD_PARAM;
  }
  /* LazyBear's WaveTrend Oscillator (TradingView, 2014), lines 14 to 21: the
   * typical price's distance from its own exponential average, normalised by
   * an exponential average of that distance's absolute value and by Lambert's
   * CCI constant, then smoothed.
   *
   *    ap  = (H + L + C)/3
   *    esa = EMA(ap, n1)
   *    d   = EMA(|ap - esa|, n1)
   *    ci  = (ap - esa) / (0.015 * d)
   *    WT1 = EMA(ci, n2)        WT2 = SMA(WT1, n3)
   *
   * The middle stage is an exponential CCI, not TA_CCI: cci.c averages with
   * an SMA and takes the mean deviation around that window's own SMA, where
   * this uses two exponential averages.
   *
   * Agrees with the composed chain to rounding: each stage seeds as
   * ema.c and sma.c do, and each stage boundary is the callee's LOOKBACK,
   * never (period-1), or an EMA unstable period breaks it.
   */
  /* This ptr will point on a circular buffer of at least
   * "optInSignalPeriod" element.
   */
  lookbackTotal = wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core);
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
  if (optInSignalPeriod <= 256) {
    wtBuffer = wavetrend_wtBuffer_slot ?? new Float64Array(256);
    wavetrend_wtBuffer_slot = null;
  } else {
    wtBuffer = new Float64Array(optInSignalPeriod);
  }
  if (wtBuffer.length < optInSignalPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_wtBuffer = optInSignalPeriod - 1;
  wtBuffer_Idx = 0;
  lookbackChannel = emaLookbackPositional(optInChannelPeriod, core);
  lookbackAverage = emaLookbackPositional(optInAveragePeriod, core);
  /* k1 and beta1 sum to exactly 1.0. Each subtraction is exact only from an
   * operand in [0.5,1): at a period of 2 or less that is k, above it beta.
   * Above a period of 2 beta stays as the divide wrote it: a register last
   * written by a subtraction costs each FMA reading it one more cycle on Intel
   * P-cores.
   */
  beta1 = (optInChannelPeriod - 1) / (optInChannelPeriod + 1);
  k1 = 1.0 - beta1;
  if (beta1 < 0.5) {
    beta1 = 1.0 - k1;
  }
  beta2 = (optInAveragePeriod - 1) / (optInAveragePeriod + 1);
  k2 = 1.0 - beta2;
  devScale = 0.015 * k1;
  esa = 0.0;
  d = 0.0;
  ci = 0.0;
  wt1 = 0.0;
  wt1Sum = 0.0;
  sumEsa = 0.0;
  sumD = 0.0;
  sumCi = 0.0;
  sumSignal = 0.0;
  nAp = 0;
  prevAp = 0.0;
  prevEsa = 0.0;
  /* The first-bar seed does not move with startIdx: esa starts on bar 0,
   * each later stage on its feeder's value where the default seeds it, and
   * from bar 1 on prevEsa is an average, so the fixpoint test needs no count.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    today = 0;
    while (today <= startIdx) {
      ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
      if (nAp === 0) {
        esa = ap;
      } else {
        {
          const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          esa = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      if (nAp >= startIdx - lookbackTotal + lookbackChannel) {
        num = ap - esa;
        if (ap === prevAp && esa === prevEsa) {
          num = 0.0;
        }
        dev = Math.abs(num);
        if (nAp === startIdx - lookbackTotal + lookbackChannel) {
          d = dev / k1;
        } else {
          {
            const _a: number = beta1, _b: number = d, _c: number = dev;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            d = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
        if (nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel) {
          scaledDev = devScale * d;
          if (scaledDev > 0.0) {
            ci = num / scaledDev;
          } else {
            ci = 0.0;
          }
          if (nAp === startIdx - lookbackTotal + lookbackChannel + lookbackChannel) {
            wt1Sum = ci / k2;
            wt1 = ci;
          } else {
            {
              const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
              const _p = _a * _b;
              let _t = 134217729 * _a;
              const _ah = _t - (_t - _a), _al = _a - _ah;
              _t = 134217729 * _b;
              const _bh = _t - (_t - _b), _bl = _b - _bh;
              const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
              const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
              const _v = _tl + _pl, _v2 = _v + _v;
              const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
              wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
                : _w && _v2 !== (_th + _v2) - _th ? _th + _v
                : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
            }
            wt1 = k2 * wt1Sum;
          }
          if (nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel + lookbackAverage) {
            wtBuffer[wtBuffer_Idx] = wt1;
            sumSignal = sumSignal + wt1;
            wtBuffer_Idx++;
            if (wtBuffer_Idx > maxIdx_wtBuffer) {
              wtBuffer_Idx = 0;
            }
          }
        }
      }
      prevAp = ap;
      prevEsa = esa;
      nAp = nAp + 1;
      today = today + 1;
    }
  } else {
    today = startIdx - lookbackTotal;
    /* Warm-up. Runs through startIdx inclusive: the last pass is the one that
     * completes the signal window, so it leaves the first output in the state.
     */
    while (today <= startIdx) {
      ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
      /* Stage 1: the exponential average of the typical price. */
      if (nAp < optInChannelPeriod) {
        sumEsa = sumEsa + ap;
        if (nAp === optInChannelPeriod - 1) {
          esa = sumEsa / optInChannelPeriod;
        }
      } else {
        {
          const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          esa = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      /* Stage 2: the exponential average of the absolute distance, over what
       * stage 1 publishes. The counter is compared before it is subtracted,
       * never after: the Rust backend renders these as usize.
       */
      if (nAp >= lookbackChannel) {
        nDev = nAp - lookbackChannel;
        /* GUARD 1, the fixpoint test. With a constant input the exponential
         * step stops moving once k*|ap - esa| falls under half an ulp, and
         * esa then FREEZES up to (n1+1)/4 ulps away from the price. That
         * frozen residue is a real non-zero distance, so the naive form
         * divides it by its own exponential average and walks to
         * +/-1/0.015 = +/-66.67 -- an extreme reading produced by nothing
         * but rounding. When the pair has not moved, the average has reached
         * its fixpoint and the distance is exactly that residue, so the
         * numerator is taken as zero. The test is exact, so it is
         * independent of scale and period.
         *
         * Only once prevEsa is an average: on the bar that seeds esa it is
         * still the 0.0 placeholder, which a seed of exactly 0.0 equals.
         */
        num = ap - esa;
        if (nAp >= optInChannelPeriod && ap === prevAp && esa === prevEsa) {
          num = 0.0;
        }
        dev = Math.abs(num);
        if (nDev < optInChannelPeriod) {
          sumD = sumD + dev;
          if (nDev === optInChannelPeriod - 1) {
            d = sumD / optInChannelPeriod / k1;
          }
        } else {
          {
            const _a: number = beta1, _b: number = d, _c: number = dev;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            d = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
        /* Stage 3: the oscillator, then its own smoothing. */
        if (nDev >= lookbackChannel) {
          nCi = nDev - lookbackChannel;
          /* GUARD 2, the exact divisor. Test the PRODUCT the division uses,
           * not the deviation: 0.015*d underflows to zero while d is still
           * non-zero (#395). A zero divisor is 0/0 -- no distance against no
           * average distance -- so the oscillator reads its neutral 0.0
           * (#112), as tsi.c does.
           */
          scaledDev = devScale * d;
          if (scaledDev > 0.0) {
            ci = num / scaledDev;
          } else {
            ci = 0.0;
          }
          if (nCi < optInAveragePeriod) {
            sumCi = sumCi + ci;
            if (nCi === optInAveragePeriod - 1) {
              wt1 = sumCi / optInAveragePeriod;
              wt1Sum = wt1 / k2;
            }
          } else {
            {
              const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
              const _p = _a * _b;
              let _t = 134217729 * _a;
              const _ah = _t - (_t - _a), _al = _a - _ah;
              _t = 134217729 * _b;
              const _bh = _t - (_t - _b), _bl = _b - _bh;
              const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
              const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
              const _v = _tl + _pl, _v2 = _v + _v;
              const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
              wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
                : _w && _v2 !== (_th + _v2) - _th ? _th + _v
                : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
            }
            wt1 = k2 * wt1Sum;
          }
          if (nCi >= lookbackAverage) {
            wtBuffer[wtBuffer_Idx] = wt1;
            sumSignal = sumSignal + wt1;
            wtBuffer_Idx++;
            if (wtBuffer_Idx > maxIdx_wtBuffer) {
              wtBuffer_Idx = 0;
            }
          }
        }
      }
      prevAp = ap;
      prevEsa = esa;
      nAp = nAp + 1;
      today = today + 1;
    }
  }
  /* The first output. The warm-up's last pass stored this bar's WT1 into the
   * ring and added it to the running sum, so the average is ready here.
   */
  outWT1[0] = wt1;
  outWT2[0] = sumSignal / optInSignalPeriod;
  outIdx = 1;
  if (optInSignalPeriod === 1) {
    /* sma.c's copy at period 1. */
    while (today <= endIdx) {
      ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
      {
        const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        esa = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      num = ap - esa;
      if (ap === prevAp && esa === prevEsa) {
        num = 0.0;
      }
      dev = Math.abs(num);
      {
        const _a: number = beta1, _b: number = d, _c: number = dev;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        d = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      scaledDev = devScale * d;
      if (scaledDev > 0.0) {
        ci = num / scaledDev;
      } else {
        ci = 0.0;
      }
      {
        const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      wt1 = k2 * wt1Sum;
      outWT1[outIdx] = wt1;
      outWT2[outIdx] = wt1;
      outIdx = outIdx + 1;
      prevAp = ap;
      prevEsa = esa;
      today = today + 1;
    }
  } else {
    resumInterval = 4096;
    while (resumInterval < ((32 * optInSignalPeriod) | 0)) {
      resumInterval <<= 1;
    }
    runEndIdx = startIdx + resumInterval - 1;
    while (today <= endIdx) {
      if (runEndIdx > endIdx) {
        runEndIdx = endIdx;
      }
      while (today <= runEndIdx) {
        ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
        {
          const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          esa = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        num = ap - esa;
        if (ap === prevAp && esa === prevEsa) {
          num = 0.0;
        }
        dev = Math.abs(num);
        {
          const _a: number = beta1, _b: number = d, _c: number = dev;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          d = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        scaledDev = devScale * d;
        if (scaledDev > 0.0) {
          ci = num / scaledDev;
        } else {
          ci = 0.0;
        }
        {
          const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        wt1 = k2 * wt1Sum;
        /* sma.c's step. */
        sumSignal = sumSignal + (wt1 - wtBuffer[wtBuffer_Idx]);
        wtBuffer[wtBuffer_Idx] = wt1;
        outWT1[outIdx] = wt1;
        outWT2[outIdx] = sumSignal / optInSignalPeriod;
        outIdx = outIdx + 1;
        wtBuffer_Idx++;
        if (wtBuffer_Idx > maxIdx_wtBuffer) {
          wtBuffer_Idx = 0;
        }
        prevAp = ap;
        prevEsa = esa;
        today = today + 1;
      }
      /* sma.c's re-sum of the previous window, in its order: the ring's
       * current slot holds the oldest value.
       */
      if (today <= endIdx) {
        t0 = wtBuffer[wtBuffer_Idx];
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        j = wtBuffer_Idx + 1;
        while (j + 3 < optInSignalPeriod) {
          t1 += wtBuffer[j];
          t2 += wtBuffer[j + 1];
          t3 += wtBuffer[j + 2];
          t0 += wtBuffer[j + 3];
          j += 4;
        }
        if (j < optInSignalPeriod) {
          t1 += wtBuffer[j];
        }
        if (j + 1 < optInSignalPeriod) {
          t2 += wtBuffer[j + 1];
        }
        if (j + 2 < optInSignalPeriod) {
          t3 += wtBuffer[j + 2];
        }
        for (j = (optInSignalPeriod - wtBuffer_Idx) & 3; j > 0; j -= 1) {
          tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = tempReal;
        }
        j = 0;
        while (j + 3 < wtBuffer_Idx) {
          t0 += wtBuffer[j];
          t1 += wtBuffer[j + 1];
          t2 += wtBuffer[j + 2];
          t3 += wtBuffer[j + 3];
          j += 4;
        }
        if (j < wtBuffer_Idx) {
          t0 += wtBuffer[j];
        }
        if (j + 1 < wtBuffer_Idx) {
          t1 += wtBuffer[j + 1];
        }
        if (j + 2 < wtBuffer_Idx) {
          t2 += wtBuffer[j + 2];
        }
        for (j = wtBuffer_Idx & 3; j > 0; j -= 1) {
          tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = tempReal;
        }
        sumSignal = t0 + t1 + (t2 + t3);
        runEndIdx = today + resumInterval - 1;
      }
    }
  }
  if (wtBuffer.length === 256) {
    wavetrend_wtBuffer_slot = wtBuffer;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function wavetrendPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
  outWT1: Float64Array,
  outWT2: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('WAVETREND', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('WAVETREND', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInChannelPeriod !== 'number' || (optInChannelPeriod | 0) !== optInChannelPeriod) {
    optInChannelPeriod = requireInt32('WAVETREND', 'channelPeriod', optInChannelPeriod);
  }
  if (optInChannelPeriod === 0) {
    optInChannelPeriod = 0;
  }
  if (typeof optInAveragePeriod !== 'number' || (optInAveragePeriod | 0) !== optInAveragePeriod) {
    optInAveragePeriod = requireInt32('WAVETREND', 'averagePeriod', optInAveragePeriod);
  }
  if (optInAveragePeriod === 0) {
    optInAveragePeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('WAVETREND', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('WAVETREND', startIdx, endIdx);
  }
  const guardLookback = wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('WAVETREND', PARAM_RANGES, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('WAVETREND', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('WAVETREND', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('WAVETREND', 'prices.close', inClose, guardInLen);
  }
  if (!(outWT1 instanceof Float64Array && outWT1.length >= guardOutLen && outWT1.length > 0 && Number.isInteger(outWT1.length))) {
    requireOutput('WAVETREND', 'outWt1', outWT1, guardOutLen, Float64Array);
  }
  if (!(outWT2 instanceof Float64Array && outWT2.length >= guardOutLen && outWT2.length > 0 && Number.isInteger(outWT2.length))) {
    requireOutput('WAVETREND', 'outWt2', outWT2, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outWT1 !== inHighF64 && overlaps(outWT1, inHighF64)) {
    if (overlapsPartly(outWT1, inHighF64)) {
      throw sharedMemory('WAVETREND', 'outWt1', 'prices.high');
    }
    inHighBody = outWT1;
  }
  if (outWT1 !== inLowF64 && overlaps(outWT1, inLowF64)) {
    if (overlapsPartly(outWT1, inLowF64)) {
      throw sharedMemory('WAVETREND', 'outWt1', 'prices.low');
    }
    inLowBody = outWT1;
  }
  if (outWT1 !== inCloseF64 && overlaps(outWT1, inCloseF64)) {
    if (overlapsPartly(outWT1, inCloseF64)) {
      throw sharedMemory('WAVETREND', 'outWt1', 'prices.close');
    }
    inCloseBody = outWT1;
  }
  if (outWT2 !== inHighF64 && overlaps(outWT2, inHighF64)) {
    if (overlapsPartly(outWT2, inHighF64)) {
      throw sharedMemory('WAVETREND', 'outWt2', 'prices.high');
    }
    inHighBody = outWT2;
  }
  if (outWT2 !== inLowF64 && overlaps(outWT2, inLowF64)) {
    if (overlapsPartly(outWT2, inLowF64)) {
      throw sharedMemory('WAVETREND', 'outWt2', 'prices.low');
    }
    inLowBody = outWT2;
  }
  if (outWT2 !== inCloseF64 && overlaps(outWT2, inCloseF64)) {
    if (overlapsPartly(outWT2, inCloseF64)) {
      throw sharedMemory('WAVETREND', 'outWt2', 'prices.close');
    }
    inCloseBody = outWT2;
  }
  if (overlaps(outWT1, outWT2)) {
    throw sharedMemory('WAVETREND', 'outWt1', 'outWt2');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = wavetrendImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, outBegIdx, outNBElement, outWT1, outWT2);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('WAVETREND', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * WaveTrend Oscillator: how far the typical price sits from its own exponential
 * average, divided by an exponential average of that distance and by Lambert's CCI
 * constant, then smoothed. The reading is the plain stochastic's complaint
 * answered a different way — rather than bounding the oscillator by construction,
 * it scales it by how far price has recently been travelling, so the same numeric
 * level means the same thing in a quiet market and a fast one. The oscillator line
 * and its short simple average cross; the crossings that matter are the ones
 * beyond the extremes, which the author draws at ±53 and ±60.
 *
 * Formula and more info at
 * [ta-lib.org/functions/wavetrend](https://ta-lib.org/functions/wavetrend).
 *
 * **Notes**
 * - The middle stage is an exponential CCI, not `cci`: CCI averages with a simple
 *   moving average and takes the mean deviation around that window's own average,
 *   where this uses two exponential averages.
 * - On a market that has stopped moving, the exponential average stops moving too
 *   — once its step falls under half an ulp it freezes, a few ulps away from the
 *   price. That frozen gap is a real non-zero distance, so dividing by its own
 *   average walks the oscillator to ±66.67, an extreme reading produced by nothing
 *   but rounding. This answers 0 instead, by taking the distance as zero whenever
 *   the price and its average both repeat. Implementations without that test drift
 *   to the extreme on flat data, at a bar that depends on their arithmetic.
 * - A zero divisor is tested on the scaled deviation, the quantity the division
 *   actually uses, and answers the neutral 0 rather than dividing.
 * - Each exponential average is seeded with a simple average of its own first
 *   inputs, the same seeding TA-Lib's EMA uses, and each seeds on what the stage
 *   before it publishes. `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)`
 *   discards more of that warm-up, and it counts three times because there are
 *   three exponential stages. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
 * - The difference the author also plots is `sub(outWt1, outWt2)`.
 *
 * `outWt1[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link wavetrendLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series. `close`: Close price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link WavetrendOptions}.
 * @returns `begIdx` and the values; see {@link WavetrendResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { wavetrend } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outWt1, outWt2 } = wavetrend({ high, low, close }, {
 *   channelPeriod: 10,
 *   averagePeriod: 21,
 *   signalPeriod: 4,
 * });
 * console.log(outWt1.length + ' values from bar ' + begIdx + ':');
 * console.log('outWt1 = [' + outWt1[0]?.toFixed(4) + ', ..., ' + outWt1[outWt1.length - 1]?.toFixed(4) + ']');
 * console.log('outWt2 = [' + outWt2[0]?.toFixed(4) + ', ..., ' + outWt2[outWt2.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`cci`](https://ta-lib.org/functions/cci)
 * @see [`smi`](https://ta-lib.org/functions/smi)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 * @see [`tsi`](https://ta-lib.org/functions/tsi)
 */
export function wavetrend(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: WavetrendOptions): WavetrendResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('WAVETREND', 'prices', prices);
  }
  const o = wavetrendOptionsOf('WAVETREND', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('WAVETREND', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('WAVETREND', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('WAVETREND', 'prices.close', prices.close);
    }
  }
  let optInChannelPeriod = orDefault(o.channelPeriod, Core.INTEGER_DEFAULT);
  let optInAveragePeriod = orDefault(o.averagePeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('WAVETREND', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outWT1Arg = o.outWt1;
  const outWT2Arg = o.outWt2;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('WAVETREND', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('WAVETREND', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInChannelPeriod !== 'number' || (optInChannelPeriod | 0) !== optInChannelPeriod) {
    optInChannelPeriod = requireInt32('WAVETREND', 'channelPeriod', optInChannelPeriod);
  }
  if (optInChannelPeriod === 0) {
    optInChannelPeriod = 0;
  }
  if (typeof optInAveragePeriod !== 'number' || (optInAveragePeriod | 0) !== optInAveragePeriod) {
    optInAveragePeriod = requireInt32('WAVETREND', 'averagePeriod', optInAveragePeriod);
  }
  if (optInAveragePeriod === 0) {
    optInAveragePeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('WAVETREND', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('WAVETREND', startIdx, endIdx);
  }
  const guardLookback = wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('WAVETREND', PARAM_RANGES, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('WAVETREND', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('WAVETREND', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('WAVETREND', 'prices.close', inClose, guardInLen);
  }
  if (outWT1Arg !== undefined && !(outWT1Arg instanceof Float64Array && outWT1Arg.length >= guardOutLen && outWT1Arg.length > 0 && Number.isInteger(outWT1Arg.length))) {
    requireOutput('WAVETREND', 'outWt1', outWT1Arg, guardOutLen, Float64Array);
  }
  if (outWT2Arg !== undefined && !(outWT2Arg instanceof Float64Array && outWT2Arg.length >= guardOutLen && outWT2Arg.length > 0 && Number.isInteger(outWT2Arg.length))) {
    requireOutput('WAVETREND', 'outWt2', outWT2Arg, guardOutLen, Float64Array);
  }
  const outWT1 = outWT1Arg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outWT1Arg;
  const outWT2 = outWT2Arg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outWT2Arg;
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
  if (outWT1Arg !== undefined && inHighF64 === inHigh && outWT1 !== inHighF64 && overlaps(outWT1, inHighF64)) {
    if (overlapsPartly(outWT1, inHighF64)) {
      throw sharedMemory('WAVETREND', 'outWt1', 'prices.high');
    }
    inHighBody = outWT1;
  }
  if (outWT1Arg !== undefined && inLowF64 === inLow && outWT1 !== inLowF64 && overlaps(outWT1, inLowF64)) {
    if (overlapsPartly(outWT1, inLowF64)) {
      throw sharedMemory('WAVETREND', 'outWt1', 'prices.low');
    }
    inLowBody = outWT1;
  }
  if (outWT1Arg !== undefined && inCloseF64 === inClose && outWT1 !== inCloseF64 && overlaps(outWT1, inCloseF64)) {
    if (overlapsPartly(outWT1, inCloseF64)) {
      throw sharedMemory('WAVETREND', 'outWt1', 'prices.close');
    }
    inCloseBody = outWT1;
  }
  if (outWT2Arg !== undefined && inHighF64 === inHigh && outWT2 !== inHighF64 && overlaps(outWT2, inHighF64)) {
    if (overlapsPartly(outWT2, inHighF64)) {
      throw sharedMemory('WAVETREND', 'outWt2', 'prices.high');
    }
    inHighBody = outWT2;
  }
  if (outWT2Arg !== undefined && inLowF64 === inLow && outWT2 !== inLowF64 && overlaps(outWT2, inLowF64)) {
    if (overlapsPartly(outWT2, inLowF64)) {
      throw sharedMemory('WAVETREND', 'outWt2', 'prices.low');
    }
    inLowBody = outWT2;
  }
  if (outWT2Arg !== undefined && inCloseF64 === inClose && outWT2 !== inCloseF64 && overlaps(outWT2, inCloseF64)) {
    if (overlapsPartly(outWT2, inCloseF64)) {
      throw sharedMemory('WAVETREND', 'outWt2', 'prices.close');
    }
    inCloseBody = outWT2;
  }
  if (outWT1Arg !== undefined && outWT2Arg !== undefined && overlaps(outWT1, outWT2)) {
    throw sharedMemory('WAVETREND', 'outWt1', 'outWt2');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = wavetrendImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, outBegIdx, outNBElement, outWT1, outWT2);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('WAVETREND', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outWt1: count === outWT1.length ? outWT1 : outWT1.subarray(0, count), outWt2: count === outWT2.length ? outWT2 : outWT2.subarray(0, count) };
}
