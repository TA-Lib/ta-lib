// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, massiLookbackPositional, massiOptionsOf } from '../shared/massi.ts';
import type { MassiOptions, MassiResult } from '../shared/massi.ts';
import type { massi } from '../batch/massi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MASSI stream: one value per closed bar, bit-identical to {@link massi}
 * over the same series. Open it with {@link massiOpen} or
 * {@link massiOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/massi](https://ta-lib.org/functions/massi).
 */
export class MassiStream {
  /** @internal */
  optInK_1: number = 0;
  /** @internal */
  emaBeta: number = 0;
  /** @internal */
  ema1: number = 0;
  /** @internal */
  ema2: number = 0;
  /** @internal */
  total: number = 0;
  /** @internal */
  ratioRing_Idx: number = 0;
  /** @internal */
  maxIdx_ratioRing: number = 0;
  /** @internal */
  cb_ratioRing: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MassiStream {
    return new MassiStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link massi} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.nextEvent - this.left);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.nextEvent - this.left > Core.INDEX_MAX) {
      throw streamFailure('MASSI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price.
   * @param low - The bar's `low` value: Low price.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number): number {
    const left = this.left;
    if (left <= 0 || !finite(high) || !finite(low)) {
      return +massiUpdateEvent(this, high, low);
    }
    const optInK_1 = this.optInK_1;
    const emaBeta = this.emaBeta;
    const ema1 = fma(emaBeta, this.ema1, optInK_1 * (high - low));
    this.ema1 = ema1;
    const ema2 = fma(emaBeta, this.ema2, optInK_1 * ema1);
    this.ema2 = ema2;
    const ratio: number = Math.abs(ema2) < 2.2250738585072014e-308 ? 1.0 : ema1 / ema2;
    const ratioRing_Idx = this.ratioRing_Idx;
    const cb_ratioRing = this.cb_ratioRing;
    cb_ratioRing[ratioRing_Idx] = ratio;
    const total = this.total + ratio;
    const ratioRing_Idx2 = ratioRing_Idx + 1;
    this.ratioRing_Idx = ratioRing_Idx2;
    if (ratioRing_Idx2 > this.maxIdx_ratioRing) {
      this.ratioRing_Idx = 0;
    }
    const total_ = total - cb_ratioRing[this.ratioRing_Idx];
    this.total = total_;
    this.cur_outReal = total;
    this.left = (left - 1) | 0;
    return total;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price.
   * @param low - The bar's `low` value: Low price.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('MASSI peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let hl = 0;
    let ratio = 0;
    let tempReal = 0;
    let cur_outReal = 0;
    let ema1 = sp.ema1;
    let ema2 = sp.ema2;
    let total = sp.total;
    hl = inHigh - inLow;
    ema1 = fma(sp.emaBeta, ema1, sp.optInK_1 * hl);
    ema2 = fma(sp.emaBeta, ema2, sp.optInK_1 * ema1);
    if (Math.abs(ema2) < 2.2250738585072014e-308) {
      ratio = 1.0;
    } else {
      ratio = ema1 / ema2;
    }
    total = total + ratio;
    tempReal = total;
    cur_outReal = tempReal;
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MassiStream {
    const c = new MassiStream();
    c.optInK_1 = this.optInK_1;
    c.emaBeta = this.emaBeta;
    c.ema1 = this.ema1;
    c.ema2 = this.ema2;
    c.total = this.total;
    c.ratioRing_Idx = this.ratioRing_Idx;
    c.maxIdx_ratioRing = this.maxIdx_ratioRing;
    c.cb_ratioRing = this.cb_ratioRing.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function massiUpdateEvent(sp: MassiStream, high: number, low: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MASSI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('MASSI update', !Number.isFinite(high) ? 'high' : 'low');
  }
  massiStepImpl(sp, high, low);
  sp.left--;
  return sp.cur_outReal;
}

function massiStepImpl(sp: MassiStream, inHigh: number, inLow: number): void {
  const optInK_1 = sp.optInK_1;
  const emaBeta = sp.emaBeta;
  const ema1 = fma(emaBeta, sp.ema1, optInK_1 * (inHigh - inLow));
  sp.ema1 = ema1;
  const ema2 = fma(emaBeta, sp.ema2, optInK_1 * ema1);
  sp.ema2 = ema2;
  const ratio: number = Math.abs(ema2) < 2.2250738585072014e-308 ? 1.0 : ema1 / ema2;
  const ratioRing_Idx = sp.ratioRing_Idx;
  const cb_ratioRing = sp.cb_ratioRing;
  cb_ratioRing[ratioRing_Idx] = ratio;
  const total = sp.total + ratio;
  const ratioRing_Idx2 = ratioRing_Idx + 1;
  sp.ratioRing_Idx = ratioRing_Idx2;
  if (ratioRing_Idx2 > sp.maxIdx_ratioRing) {
    sp.ratioRing_Idx = 0;
  }
  const total_ = total - cb_ratioRing[sp.ratioRing_Idx];
  sp.total = total_;
  sp.cur_outReal = total;
}

function massiOpenImpl(
  sp: MassiStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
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
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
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
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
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
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInSlowPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ratioRing = new Float64Array(optInSlowPeriod);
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
          const _n = _p * _p > 2 ** -1000;
          ema1 = _n && _pl === 0 ? _th
            : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
            : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
            const _n = _p * _p > 2 ** -1000;
            ema2 = _n && _pl === 0 ? _th
              : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
              : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
          const _n = _p * _p > 2 ** -1000;
          ema1 = _n && _pl === 0 ? _th
            : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
            : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
            const _n = _p * _p > 2 ** -1000;
            ema2 = _n && _pl === 0 ? _th
              : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
              : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
  outReal[((0 * outStride) | 0)] = tempReal;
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
      const _n = _p * _p > 2 ** -1000;
      ema1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _n = _p * _p > 2 ** -1000;
      ema2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
    outReal[((outIdx * outStride) | 0)] = tempReal;
    outIdx = outIdx + 1;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  const capCb_ratioRing = maxIdx_ratioRing + 1;
  if (capCb_ratioRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInK_1 = optInK_1;
  sp.emaBeta = emaBeta;
  sp.ema1 = ema1;
  sp.ema2 = ema2;
  sp.total = total;
  sp.ratioRing_Idx = ratioRing_Idx;
  sp.maxIdx_ratioRing = maxIdx_ratioRing;
  sp.cb_ratioRing = ratioRing;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function massiOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MassiStream {
  const sp = MassiStream.of();
  const retCode = massiOpenImpl(sp, core, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MASSI openAndFill', inHigh.length, startIdx, massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core) < 0) {
    throw rejectedParams('MASSI openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  throw streamFailure('MASSI openAndFill', retCode);
}

/** @internal */
export function massiOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
): MassiStream {
  const sp = MassiStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = massiOpenImpl(sp, core, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MASSI open', inHigh.length, startIdx, massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core) < 0) {
    throw rejectedParams('MASSI open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  throw streamFailure('MASSI open', retCode);
}

/** @internal */
export function massiOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  core: Core = Core.DEFAULT,
): MassiStream {
  optInFastPeriod = requireInt32('MASSI open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('MASSI open', 'slowPeriod', optInSlowPeriod);
  requireArgument('MASSI open', 'prices.high', inHigh);
  requireHistory('MASSI open', 'prices.high', inHigh.length);
  requireArgument('MASSI open', 'prices.low', inLow);
  requireHistoryLength('MASSI open', 'prices.low', inLow.length, inHigh.length);
  return massiOpenInternal(core, float64(inHigh), float64(inLow), 0, optInFastPeriod, optInSlowPeriod);
}

/** @internal */
export function massiOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MassiStream {
  optInFastPeriod = requireInt32('MASSI openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('MASSI openAndFill', 'slowPeriod', optInSlowPeriod);
  requireArgument('MASSI openAndFill', 'prices.high', inHigh);
  requireHistory('MASSI openAndFill', 'prices.high', inHigh.length);
  requireArgument('MASSI openAndFill', 'prices.low', inLow);
  const guardLookback = massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MASSI openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  const guardOutLen = openFillCount('MASSI openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('MASSI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('MASSI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MASSI openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MASSI openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('MASSI openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('MASSI openAndFill', 'outReal', 'prices.low');
  }
  return massiOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInFastPeriod, optInSlowPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MASSI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link massi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price. `low`: Low price.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MassiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `massiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { massiOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = massiOpen({ high, low }, { fastPeriod: 9, slowPeriod: 25 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function massiOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MassiOptions): MassiStream {
  requireArgument('MASSI open', 'prices', prices);
  const o = massiOptionsOf('MASSI open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MASSI open', o.core);
  return massiOpenPositional(prices.high, prices.low, optInFastPeriod, optInSlowPeriod, core);
}

/**
 * {@link massiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link massi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price. `low`: Low price.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MassiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link massi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `massiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { massiOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = massiOpenAndFill({ high, low }, {
 *   fastPeriod: 9,
 *   slowPeriod: 25,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function massiOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MassiOptions): MassiResult & { stream: MassiStream } {
  requireArgument('MASSI openAndFill', 'prices', prices);
  const o = massiOptionsOf('MASSI openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MASSI openAndFill', o.core);
  const capacity = fillCapacity(massiLookbackPositional(optInFastPeriod, optInSlowPeriod, core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = massiOpenAndFillPositional(prices.high, prices.low, optInFastPeriod, optInSlowPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
