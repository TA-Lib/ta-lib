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
 *  090426 MF,CC  First version (issue #359).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  Ratio 1 once ema2 decays below the smallest normal double
 *                (#633).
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
import { PARAM_RANGES, massiLookbackPositional, massiOptionsOf } from '../shared/massi.ts';
import type { MassiOptions, MassiResult, massiLookback } from '../shared/massi.ts';

let massi_ratioRing_slot: Float64Array | null = null;

/** @internal */
export function massiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let optInK_1 = 0;
  let emaBeta = 0;
  let hl = 0;
  let ema1 = 0;
  let ema2 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let ratio = 0;
  let total = 0;
  let tempReal = 0;
  let lookbackTotal = 0;
  let lookbackEma = 0;
  let lookbackEma2 = 0;
  let today = 0;
  let outIdx = 0;
  let nBar = 0;
  let n2 = 0;
  let ratioRing!: Float64Array;
  let ratioRing_Idx = 0;
  let maxIdx_ratioRing = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 9;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 25;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackEma = emaLookbackPositional(optInFastPeriod, core);
  lookbackEma2 = ((lookbackEma * 2) | 0);
  lookbackTotal = lookbackEma2 + (optInSlowPeriod - 1);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInSlowPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSlowPeriod <= 256) {
    ratioRing = massi_ratioRing_slot ?? new Float64Array(256);
    massi_ratioRing_slot = null;
  } else {
    ratioRing = new Float64Array(optInSlowPeriod);
  }
  if (ratioRing.length < optInSlowPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_ratioRing = optInSlowPeriod - 1;
  ratioRing_Idx = 0;
  outBegIdx.value = startIdx;
  /* Dorsey's pipeline in one pass: EMA of the high-low range, EMA of that,
   * their ratio summed over a trailing window.
   *
   * Each stage seeds the way ema.c does -- by default a simple average of that
   * stage's first optInFastPeriod inputs -- and its boundary below is the
   * callee LOOKBACK, never (optInFastPeriod - 1). The two coincide exactly at
   * unstable period 0, which is where every cross-language gate runs, so
   * confusing them is invisible until TA_SetUnstablePeriod(TA_FUNC_UNST_EMA)
   * is warmed. The seed sums accumulate from 0.0 in production order; do not
   * reorder or fuse them (0.0+x is not x for x=-0.0).
   */
  emaBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  optInK_1 = 1.0 - emaBeta;
  if (emaBeta < 0.5) {
    emaBeta = 1.0 - optInK_1;
  }
  ema1 = 0.0;
  ema2 = 0.0;
  sum1 = 0.0;
  sum2 = 0.0;
  total = 0.0;
  tempReal = 0.0;
  /* The first-bar seed does not move with startIdx: the first EMA starts on
   * bar 0, the second on the first one's value where the default seeds it.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    today = 0;
    while (today <= startIdx) {
      hl = inHigh[today] - inLow[today];
      if (today === 0) {
        ema1 = hl;
      } else {
        {
          const _a: number = emaBeta, _b: number = ema1, _c: number = optInK_1 * hl;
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
      if (today >= startIdx - lookbackTotal + lookbackEma) {
        if (today === startIdx - lookbackTotal + lookbackEma) {
          ema2 = ema1;
        } else {
          {
            const _a: number = emaBeta, _b: number = ema2, _c: number = optInK_1 * ema1;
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
      if (today >= startIdx - lookbackTotal + lookbackEma2) {
        if (Math.abs(ema2) < 2.2250738585072014e-308) {
          ratio = 1.0;
        } else {
          ratio = ema1 / ema2;
        }
        ratioRing[ratioRing_Idx] = ratio;
        total = total + ratio;
        ratioRing_Idx++;
        if (ratioRing_Idx > maxIdx_ratioRing) {
          ratioRing_Idx = 0;
        }
        if (today === startIdx) {
          tempReal = total;
          total = total - ratioRing[ratioRing_Idx];
        }
      }
      today = today + 1;
    }
  } else {
    today = startIdx - lookbackTotal;
    nBar = 0;
    /* Runs through startIdx inclusive: that last pass fills the summation
     * window and so produces the first output.
     */
    while (today <= startIdx) {
      hl = inHigh[today] - inLow[today];
      if (nBar < optInFastPeriod) {
        sum1 = sum1 + hl;
        if (nBar === optInFastPeriod - 1) {
          ema1 = sum1 / optInFastPeriod;
        }
      } else {
        {
          const _a: number = emaBeta, _b: number = ema1, _c: number = optInK_1 * hl;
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
      /* The stage counter is compared BEFORE it is subtracted, never after.
       * `n2 = nBar - lookbackEma; if( n2 >= 0 )` is correct in C and broken
       * everywhere else: the Rust backend renders these as usize, so the
       * subtraction underflows for the first lookbackEma bars.
       */
      if (nBar >= lookbackEma) {
        n2 = nBar - lookbackEma;
        if (n2 < optInFastPeriod) {
          sum2 = sum2 + ema1;
          if (n2 === optInFastPeriod - 1) {
            ema2 = sum2 / optInFastPeriod;
          }
        } else {
          {
            const _a: number = emaBeta, _b: number = ema2, _c: number = optInK_1 * ema1;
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
      if (nBar >= lookbackEma2) {
        /* A flat market is the ratio's continuous limit, 1.0, not the zero
         * that an oscillator centred on zero would report: MASSI's own
         * neutral is optInSlowPeriod. ema2 is tested against the smallest
         * normal double, never an epsilon band -- a smoothed price range
         * carries the quote unit, so a fixed band would pin the whole index
         * at optInSlowPeriod for any instrument quoted under it (issue
         * #253) -- because in a flat run both EMAs decay to a subnormal
         * floor where their quotient is noise.
         */
        if (Math.abs(ema2) < 2.2250738585072014e-308) {
          ratio = 1.0;
        } else {
          ratio = ema1 / ema2;
        }
        /* TA_SUM's accumulation order -- add, publish, subtract -- reproduced
         * over a ring: the slot written here was emptied out of `total` at the
         * end of the previous bar, so nothing has to be read before the store.
         */
        ratioRing[ratioRing_Idx] = ratio;
        total = total + ratio;
        ratioRing_Idx++;
        if (ratioRing_Idx > maxIdx_ratioRing) {
          ratioRing_Idx = 0;
        }
        if (nBar === lookbackTotal) {
          tempReal = total;
          total = total - ratioRing[ratioRing_Idx];
        }
      }
      nBar = nBar + 1;
      today = today + 1;
    }
  }
  /* In-place safe: this store lands lookbackTotal bars behind the input
   * cursor, so no bar is written under a read still owed to it.
   */
  outReal[0] = tempReal;
  outIdx = 1;
  while (today <= endIdx) {
    hl = inHigh[today] - inLow[today];
    {
      const _a: number = emaBeta, _b: number = ema1, _c: number = optInK_1 * hl;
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
      const _a: number = emaBeta, _b: number = ema2, _c: number = optInK_1 * ema1;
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
    if (Math.abs(ema2) < 2.2250738585072014e-308) {
      ratio = 1.0;
    } else {
      ratio = ema1 / ema2;
    }
    ratioRing[ratioRing_Idx] = ratio;
    total = total + ratio;
    ratioRing_Idx++;
    if (ratioRing_Idx > maxIdx_ratioRing) {
      ratioRing_Idx = 0;
    }
    tempReal = total;
    total = total - ratioRing[ratioRing_Idx];
    outReal[outIdx] = tempReal;
    outIdx = outIdx + 1;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  if (ratioRing.length === 256) {
    massi_ratioRing_slot = ratioRing;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function massiPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MASSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MASSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MASSI', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MASSI', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MASSI', startIdx, endIdx);
  }
  const guardLookback = massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MASSI', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('MASSI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('MASSI', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MASSI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('MASSI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('MASSI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = massiImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MASSI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Mass Index: Donald Dorsey's non-directional measure of how the trading range
 * itself is expanding or contracting. The high-low range is smoothed by an
 * exponential moving average, that average is smoothed again by a second one of
 * the same length, and the ratio of the first to the second is summed over a
 * trailing window. Read it as a bulge detector, not a direction. A ratio above one
 * means the range is widening faster than its own smoothing can absorb, so the sum
 * rises; a narrowing range pulls it back down. Dorsey's own rule is the "reversal
 * bulge": the index rising above 27, then falling back under 26.5, warns that the
 * prevailing trend is about to reverse. Which way it reverses has to come from a
 * trend indicator, because the Mass Index has no sign of its own.
 *
 * Formula and more info at
 * [ta-lib.org/functions/massi](https://ta-lib.org/functions/massi).
 *
 * **Notes**
 * - The two periods are not interchangeable and are never swapped: `fastPeriod` is
 *   the length of both exponential averages, `slowPeriod` the length of the
 *   summation window. Some implementations reorder them when the summation window
 *   is the shorter of the two; this one does not.
 * - When every bar so far is exactly flat, high equal to low, both averages are
 *   zero. The ratio is reported as 1 there, so MASSI is exactly `slowPeriod`.
 *   After any movement, a flat stretch makes the first average decay faster than
 *   the second, and MASSI falls towards 0.
 * - Implementations disagree on how the exponential averages are seeded. TA-Lib
 *   uses its own EMA convention, the simple average of the first `fastPeriod`
 *   inputs, where Tulip Indicators, ta4j and trading-signals seed from a single
 *   raw value and converge to these values only after many bars. Published sample
 *   vectors, including the one in Achelis, are seeded that way and match only in
 *   the tail. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
 * - MASSI inherits EMA's unstable period rather than owning one, and inherits it
 *   twice: when `FuncUnstId.EMA`, set to a count or to an Auto level, discards `u`
 *   bars from an EMA of `fastPeriod`, MASSI's first output moves by 2u.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link massiLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price.
 *   `low`: Low price.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MassiOptions}.
 * @returns `begIdx` and the values; see {@link MassiResult}. Each output is a view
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
 * import { massi } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = massi({ high, low }, {
 *   fastPeriod: 9,
 *   slowPeriod: 25,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`cvi`](https://ta-lib.org/functions/cvi)
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`natr`](https://ta-lib.org/functions/natr)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`sum`](https://ta-lib.org/functions/sum)
 */
export function massi(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MassiOptions): MassiResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('MASSI', 'prices', prices);
  }
  const o = massiOptionsOf('MASSI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('MASSI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('MASSI', 'prices.low', prices.low);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MASSI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MASSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MASSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MASSI', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MASSI', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MASSI', startIdx, endIdx);
  }
  const guardLookback = massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MASSI', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('MASSI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('MASSI', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MASSI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('MASSI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('MASSI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = massiImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MASSI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
