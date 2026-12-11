// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, rviLookbackPositional, rviOptionsOf } from '../shared/rvi.ts';
import type { RviOptions, RviResult } from '../shared/rvi.ts';
import type { rvi } from '../batch/rvi.ts';

/**** Streaming API *****/

/**
 * A live RVI stream: one value per closed bar, bit-identical to {@link rvi} over
 * the same series. Open it with {@link rviOpen} or {@link rviOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rvi](https://ta-lib.org/functions/rvi).
 */
export class RviStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInStdDevPeriod: number = 0;
  /** @internal */
  shift: number = 0;
  /** @internal */
  periodTotal1: number = 0;
  /** @internal */
  periodTotal2: number = 0;
  /** @internal */
  peakTotal2: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  prevUp: number = 0;
  /** @internal */
  prevDn: number = 0;
  /** @internal */
  wAlpha: number = 0;
  /** @internal */
  wBeta: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  barsSinceReseed: number = 0;
  /** @internal */
  nbInitialElementNeeded: number = 0;
  /** @internal */
  j: number = 0;
  /** @internal */
  windowStart: number = 0;
  /** @internal */
  today: number = 0;
  /** @internal */
  lag1_inReal: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): RviStream {
    return new RviStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rvi} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('RVI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/value series, canonically the
   *   close.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('RVI update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('RVI update', 'real');
    }
    rviStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/value series, canonically the
   *   close.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('RVI peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tempReal = 0;
    let meanValue1 = 0;
    let variance = 0;
    let sigma = 0;
    let delta = 0;
    let upValue = 0;
    let dnValue = 0;
    let total = 0;
    let barsSinceReseed = sp.barsSinceReseed;
    let cur_outReal = 0;
    let j = 0;
    let peakTotal2 = sp.peakTotal2;
    let periodTotal1 = sp.periodTotal1;
    let periodTotal2 = sp.periodTotal2;
    let prevDn = sp.prevDn;
    let prevUp = sp.prevUp;
    let shift = sp.shift;
    let trailingIdx = sp.trailingIdx;
    let windowStart = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.today & sp.xMask;
    pkVal0 = inReal;
    tempReal = (((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal[sp.today & sp.xMask] : pkVal0) - shift;
    periodTotal1 += tempReal;
    tempReal *= tempReal;
    periodTotal2 += tempReal;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanValue1 = periodTotal1 * sp.invPeriod;
    variance = periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
    tempReal = (((trailingIdx & sp.xMask) !== pkSlot0) ? sp.x_inReal[trailingIdx & sp.xMask] : pkVal0) - shift;
    periodTotal1 -= tempReal;
    tempReal *= tempReal;
    periodTotal2 -= tempReal;
    trailingIdx += 1;
    barsSinceReseed -= 1;
    if (variance < 1e-6 * (peakTotal2 * sp.invPeriod) || barsSinceReseed <= 0) {
      windowStart = sp.today - sp.nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= sp.today; j += 1) {
        tempReal += ((j & sp.xMask) !== pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
      }
      shift = tempReal * sp.invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = windowStart; j <= sp.today; j += 1) {
        tempReal = (((j & sp.xMask) !== pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0) - shift;
        periodTotal1 += tempReal;
        tempReal *= tempReal;
        periodTotal2 += tempReal;
      }
      meanValue1 = periodTotal1 * sp.invPeriod;
      variance = periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
      if (variance < 1e-6 * (periodTotal2 * sp.invPeriod)) {
        shift = ((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal[sp.today & sp.xMask] : pkVal0;
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = windowStart; j <= sp.today; j += 1) {
          tempReal = (((j & sp.xMask) !== pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0) - shift;
          periodTotal1 += tempReal;
          tempReal *= tempReal;
          periodTotal2 += tempReal;
        }
        meanValue1 = periodTotal1 * sp.invPeriod;
        variance = periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
      }
      if (variance < 1e-12 * (periodTotal2 * sp.invPeriod)) {
        variance = 0.0;
      }
      tempReal = (((windowStart & sp.xMask) !== pkSlot0) ? sp.x_inReal[windowStart & sp.xMask] : pkVal0) - shift;
      periodTotal1 -= tempReal;
      tempReal *= tempReal;
      periodTotal2 -= tempReal;
    }
    sigma = Math.sqrt(variance);
    delta = (((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal[sp.today & sp.xMask] : pkVal0) - ((((sp.today - 1) & sp.xMask) !== pkSlot0) ? sp.x_inReal[(sp.today - 1) & sp.xMask] : pkVal0);
    upValue = 0.0;
    dnValue = 0.0;
    if (delta > 0.0) {
      upValue = sigma;
    } else if (delta < 0.0) {
      dnValue = sigma;
    }
    prevUp = fma(sp.wBeta, prevUp, sp.wAlpha * upValue);
    prevDn = fma(sp.wBeta, prevDn, sp.wAlpha * dnValue);
    total = prevUp + prevDn;
    cur_outReal = (total === 0.0) ? 50.0 : 100.0 * (prevUp / total);
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): RviStream {
    const c = new RviStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInStdDevPeriod = this.optInStdDevPeriod;
    c.shift = this.shift;
    c.periodTotal1 = this.periodTotal1;
    c.periodTotal2 = this.periodTotal2;
    c.peakTotal2 = this.peakTotal2;
    c.invPeriod = this.invPeriod;
    c.prevUp = this.prevUp;
    c.prevDn = this.prevDn;
    c.wAlpha = this.wAlpha;
    c.wBeta = this.wBeta;
    c.trailingIdx = this.trailingIdx;
    c.barsSinceReseed = this.barsSinceReseed;
    c.nbInitialElementNeeded = this.nbInitialElementNeeded;
    c.j = this.j;
    c.windowStart = this.windowStart;
    c.today = this.today;
    c.lag1_inReal = this.lag1_inReal;
    c.xMask = this.xMask;
    c.x_inReal = this.x_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function rviStepImpl(sp: RviStream, inReal: number): void {
  let tempReal = 0;
  let meanValue1 = 0;
  let variance = 0;
  let sigma = 0;
  let delta = 0;
  let upValue = 0;
  let dnValue = 0;
  let total = 0;
  sp.x_inReal[sp.today & sp.xMask] = inReal;
  tempReal = sp.x_inReal[sp.today & sp.xMask] - sp.shift;
  sp.periodTotal1 += tempReal;
  tempReal *= tempReal;
  sp.periodTotal2 += tempReal;
  sp.peakTotal2 = (sp.periodTotal2 > sp.peakTotal2) ? sp.periodTotal2 : sp.peakTotal2;
  meanValue1 = sp.periodTotal1 * sp.invPeriod;
  variance = sp.periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
  tempReal = sp.x_inReal[sp.trailingIdx & sp.xMask] - sp.shift;
  sp.periodTotal1 -= tempReal;
  tempReal *= tempReal;
  sp.periodTotal2 -= tempReal;
  sp.trailingIdx += 1;
  sp.barsSinceReseed -= 1;
  if (variance < 1e-6 * (sp.peakTotal2 * sp.invPeriod) || sp.barsSinceReseed <= 0) {
    sp.barsSinceReseed = ((32 * sp.optInStdDevPeriod) | 0);
    sp.windowStart = sp.today - sp.nbInitialElementNeeded;
    tempReal = 0.0;
    for (sp.j = sp.windowStart; sp.j <= sp.today; sp.j += 1) {
      tempReal += sp.x_inReal[sp.j & sp.xMask];
    }
    sp.shift = tempReal * sp.invPeriod;
    sp.periodTotal1 = 0.0;
    sp.periodTotal2 = 0.0;
    for (sp.j = sp.windowStart; sp.j <= sp.today; sp.j += 1) {
      tempReal = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
      sp.periodTotal1 += tempReal;
      tempReal *= tempReal;
      sp.periodTotal2 += tempReal;
    }
    meanValue1 = sp.periodTotal1 * sp.invPeriod;
    variance = sp.periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
    if (variance < 1e-6 * (sp.periodTotal2 * sp.invPeriod)) {
      sp.shift = sp.x_inReal[sp.today & sp.xMask];
      sp.periodTotal1 = 0.0;
      sp.periodTotal2 = 0.0;
      for (sp.j = sp.windowStart; sp.j <= sp.today; sp.j += 1) {
        tempReal = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
        sp.periodTotal1 += tempReal;
        tempReal *= tempReal;
        sp.periodTotal2 += tempReal;
      }
      meanValue1 = sp.periodTotal1 * sp.invPeriod;
      variance = sp.periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
    }
    sp.peakTotal2 = sp.periodTotal2;
    if (variance < 1e-12 * (sp.periodTotal2 * sp.invPeriod)) {
      variance = 0.0;
    }
    tempReal = sp.x_inReal[sp.windowStart & sp.xMask] - sp.shift;
    sp.periodTotal1 -= tempReal;
    tempReal *= tempReal;
    sp.periodTotal2 -= tempReal;
  }
  sigma = Math.sqrt(variance);
  delta = sp.x_inReal[sp.today & sp.xMask] - sp.x_inReal[(sp.today - 1) & sp.xMask];
  upValue = 0.0;
  dnValue = 0.0;
  if (delta > 0.0) {
    upValue = sigma;
  } else if (delta < 0.0) {
    dnValue = sigma;
  }
  sp.prevUp = fma(sp.wBeta, sp.prevUp, sp.wAlpha * upValue);
  sp.prevDn = fma(sp.wBeta, sp.prevDn, sp.wAlpha * dnValue);
  total = sp.prevUp + sp.prevDn;
  sp.cur_outReal = (total === 0.0) ? 50.0 : 100.0 * (sp.prevUp / total);
  sp.today += 1;
  sp.lag1_inReal = inReal;
}

function rviOpenImpl(
  sp: RviStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let tempReal = 0;
  let shift = 0;
  let periodTotal1 = 0;
  let periodTotal2 = 0;
  let meanValue1 = 0;
  let variance = 0;
  let peakTotal2 = 0;
  let invPeriod = 0;
  let sigma = 0;
  let delta = 0;
  let upValue = 0;
  let dnValue = 0;
  let upTotal = 0;
  let dnTotal = 0;
  let prevUp = 0;
  let prevDn = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let total = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let today = 0;
  let anchorIdx = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  let nbInitialElementNeeded = 0;
  let lookbackTotal = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInStdDevPeriod === Core.INTEGER_DEFAULT) {
    optInStdDevPeriod = 10;
  } else if (optInStdDevPeriod < 2 || optInStdDevPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* wAlpha is derived FROM wBeta, never the reverse (rma.c): only that order
   * makes the pair sum to exactly 1, and TA_RMA over this function's two legs
   * has to be bit for bit what the fused step below computes.
   */
  wBeta = (optInTimePeriod - 1) / optInTimePeriod;
  wAlpha = 1.0 - wBeta;
  /* The per-bar sigma is var.c's step transcribed unchanged -- shifted running
   * sums against a near-window anchor, the reseed trigger, its floor, and the
   * re-remove under the new shift. Any algebraically equal spelling is a
   * different double, and the reference this is differenced against is
   * TA_STDDEV anchored at this call's own start.
   */
  nbInitialElementNeeded = optInStdDevPeriod - 1;
  invPeriod = 1.0 / optInStdDevPeriod;
  anchorIdx = startIdx - lookbackTotal;
  trailingIdx = anchorIdx;
  shift = inReal[anchorIdx];
  periodTotal1 = 0.0;
  periodTotal2 = 0.0;
  today = anchorIdx + nbInitialElementNeeded;
  for (j = anchorIdx; j < today; j += 1) {
    tempReal = inReal[j] - shift;
    periodTotal1 += tempReal;
    tempReal *= tempReal;
    periodTotal2 += tempReal;
  }
  barsSinceReseed = ((32 * optInStdDevPeriod) | 0);
  peakTotal2 = periodTotal2;
  /* Seed both legs with the simple average of the first 'optInTimePeriod'
   * volatilities, as rma.c seeds. optInStdDevPeriod >= 2 is what keeps the
   * inReal[today-1] below in bounds on the very first bar.
   */
  upTotal = 0.0;
  dnTotal = 0.0;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    tempReal = inReal[today] - shift;
    periodTotal1 += tempReal;
    tempReal *= tempReal;
    periodTotal2 += tempReal;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanValue1 = periodTotal1 * invPeriod;
    variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
    tempReal = inReal[trailingIdx] - shift;
    periodTotal1 -= tempReal;
    tempReal *= tempReal;
    periodTotal2 -= tempReal;
    trailingIdx += 1;
    barsSinceReseed -= 1;
    if (variance < 1e-6 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInStdDevPeriod) | 0);
      windowStart = today - nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal = inReal[j] - shift;
        periodTotal1 += tempReal;
        tempReal *= tempReal;
        periodTotal2 += tempReal;
      }
      meanValue1 = periodTotal1 * invPeriod;
      variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      if (variance < 1e-6 * (periodTotal2 * invPeriod)) {
        shift = inReal[today];
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = windowStart; j <= today; j += 1) {
          tempReal = inReal[j] - shift;
          periodTotal1 += tempReal;
          tempReal *= tempReal;
          periodTotal2 += tempReal;
        }
        meanValue1 = periodTotal1 * invPeriod;
        variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      }
      peakTotal2 = periodTotal2;
      if (variance < 1e-12 * (periodTotal2 * invPeriod)) {
        variance = 0.0;
      }
      tempReal = inReal[windowStart] - shift;
      periodTotal1 -= tempReal;
      tempReal *= tempReal;
      periodTotal2 -= tempReal;
    }
    sigma = Math.sqrt(variance);
    delta = inReal[today] - inReal[today - 1];
    if (delta > 0.0) {
      upTotal += sigma;
    } else if (delta < 0.0) {
      dnTotal += sigma;
    }
    today += 1;
  }
  prevUp = upTotal / optInTimePeriod;
  prevDn = dnTotal / optInTimePeriod;
  /* Skip the unstable period. Same step, smoothed but not stored. */
  i = lookbackTotal - (optInStdDevPeriod - 1 + (optInTimePeriod - 1));
  while (i !== 0) {
    tempReal = inReal[today] - shift;
    periodTotal1 += tempReal;
    tempReal *= tempReal;
    periodTotal2 += tempReal;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanValue1 = periodTotal1 * invPeriod;
    variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
    tempReal = inReal[trailingIdx] - shift;
    periodTotal1 -= tempReal;
    tempReal *= tempReal;
    periodTotal2 -= tempReal;
    trailingIdx += 1;
    barsSinceReseed -= 1;
    if (variance < 1e-6 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInStdDevPeriod) | 0);
      windowStart = today - nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal = inReal[j] - shift;
        periodTotal1 += tempReal;
        tempReal *= tempReal;
        periodTotal2 += tempReal;
      }
      meanValue1 = periodTotal1 * invPeriod;
      variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      if (variance < 1e-6 * (periodTotal2 * invPeriod)) {
        shift = inReal[today];
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = windowStart; j <= today; j += 1) {
          tempReal = inReal[j] - shift;
          periodTotal1 += tempReal;
          tempReal *= tempReal;
          periodTotal2 += tempReal;
        }
        meanValue1 = periodTotal1 * invPeriod;
        variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      }
      peakTotal2 = periodTotal2;
      if (variance < 1e-12 * (periodTotal2 * invPeriod)) {
        variance = 0.0;
      }
      tempReal = inReal[windowStart] - shift;
      periodTotal1 -= tempReal;
      tempReal *= tempReal;
      periodTotal2 -= tempReal;
    }
    sigma = Math.sqrt(variance);
    delta = inReal[today] - inReal[today - 1];
    upValue = 0.0;
    dnValue = 0.0;
    if (delta > 0.0) {
      upValue = sigma;
    } else if (delta < 0.0) {
      dnValue = sigma;
    }
    {
      const _a: number = wBeta, _b: number = prevUp, _c: number = wAlpha * upValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevUp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = wBeta, _b: number = prevDn, _c: number = wAlpha * dnValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevDn = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
    i -= 1;
  }
  /* A tie feeds neither leg, so both can be exactly zero at the same bar --
   * reachable on real data whenever the smoothing has no memory. Test the
   * total exactly: a band would carry the quote unit and zero the oscillator
   * for any instrument priced under it.
   */
  total = prevUp + prevDn;
  outReal[((0 * outStride) | 0)] = (total === 0.0) ? 50.0 : 100.0 * (prevUp / total);
  outIdx = 1;
  while (today <= endIdx) {
    tempReal = inReal[today] - shift;
    periodTotal1 += tempReal;
    tempReal *= tempReal;
    periodTotal2 += tempReal;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanValue1 = periodTotal1 * invPeriod;
    variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
    tempReal = inReal[trailingIdx] - shift;
    periodTotal1 -= tempReal;
    tempReal *= tempReal;
    periodTotal2 -= tempReal;
    trailingIdx += 1;
    barsSinceReseed -= 1;
    if (variance < 1e-6 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInStdDevPeriod) | 0);
      windowStart = today - nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal = inReal[j] - shift;
        periodTotal1 += tempReal;
        tempReal *= tempReal;
        periodTotal2 += tempReal;
      }
      meanValue1 = periodTotal1 * invPeriod;
      variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      if (variance < 1e-6 * (periodTotal2 * invPeriod)) {
        shift = inReal[today];
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = windowStart; j <= today; j += 1) {
          tempReal = inReal[j] - shift;
          periodTotal1 += tempReal;
          tempReal *= tempReal;
          periodTotal2 += tempReal;
        }
        meanValue1 = periodTotal1 * invPeriod;
        variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      }
      peakTotal2 = periodTotal2;
      if (variance < 1e-12 * (periodTotal2 * invPeriod)) {
        variance = 0.0;
      }
      tempReal = inReal[windowStart] - shift;
      periodTotal1 -= tempReal;
      tempReal *= tempReal;
      periodTotal2 -= tempReal;
    }
    sigma = Math.sqrt(variance);
    delta = inReal[today] - inReal[today - 1];
    upValue = 0.0;
    dnValue = 0.0;
    if (delta > 0.0) {
      upValue = sigma;
    } else if (delta < 0.0) {
      dnValue = sigma;
    }
    {
      const _a: number = wBeta, _b: number = prevUp, _c: number = wAlpha * upValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevUp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = wBeta, _b: number = prevDn, _c: number = wAlpha * dnValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevDn = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    total = prevUp + prevDn;
    outReal[((outIdx++ * outStride) | 0)] = (total === 0.0) ? 50.0 : 100.0 * (prevUp / total);
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capX = today - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inReal = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInStdDevPeriod = optInStdDevPeriod;
  sp.shift = shift;
  sp.periodTotal1 = periodTotal1;
  sp.periodTotal2 = periodTotal2;
  sp.peakTotal2 = peakTotal2;
  sp.invPeriod = invPeriod;
  sp.prevUp = prevUp;
  sp.prevDn = prevDn;
  sp.wAlpha = wAlpha;
  sp.wBeta = wBeta;
  sp.trailingIdx = trailingIdx;
  sp.barsSinceReseed = barsSinceReseed;
  sp.nbInitialElementNeeded = nbInitialElementNeeded;
  sp.j = j;
  sp.windowStart = windowStart;
  sp.today = today;
  sp.lag1_inReal = inReal[historyLen - 1];
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function rviOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RviStream {
  const sp = RviStream.of(core);
  const retCode = rviOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInStdDevPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RVI openAndFill', inReal.length, startIdx, rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core) < 0) {
    throw rejectedParams('RVI openAndFill', PARAM_RANGES, optInTimePeriod, optInStdDevPeriod);
  }
  throw streamFailure('RVI openAndFill', retCode);
}

/** @internal */
export function rviOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
): RviStream {
  const sp = RviStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rviOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInStdDevPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RVI open', inReal.length, startIdx, rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core) < 0) {
    throw rejectedParams('RVI open', PARAM_RANGES, optInTimePeriod, optInStdDevPeriod);
  }
  throw streamFailure('RVI open', retCode);
}

/** @internal */
export function rviOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  core: Core = Core.DEFAULT,
): RviStream {
  optInTimePeriod = requireInt32('RVI open', 'timePeriod', optInTimePeriod);
  optInStdDevPeriod = requireInt32('RVI open', 'stdDevPeriod', optInStdDevPeriod);
  requireArgument('RVI open', 'real', inReal);
  requireHistory('RVI open', 'real', inReal.length);
  return rviOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInStdDevPeriod);
}

/** @internal */
export function rviOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RviStream {
  optInTimePeriod = requireInt32('RVI openAndFill', 'timePeriod', optInTimePeriod);
  optInStdDevPeriod = requireInt32('RVI openAndFill', 'stdDevPeriod', optInStdDevPeriod);
  requireArgument('RVI openAndFill', 'real', inReal);
  requireHistory('RVI openAndFill', 'real', inReal.length);
  const guardLookback = rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RVI openAndFill', PARAM_RANGES, optInTimePeriod, optInStdDevPeriod);
  }
  const guardOutLen = openFillCount('RVI openAndFill', inReal.length, guardLookback);
  requireOutput('RVI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('RVI openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('RVI openAndFill', 'outReal', 'real');
  }
  return rviOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInStdDevPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live RVI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link rvi} there.
 *
 * @param real - Warm-up history. Source price/value series, canonically the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RviOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rviLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { rviOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = rviOpen(series, { timePeriod: 14, stdDevPeriod: 10 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function rviOpen(real: ArrayLike<number>, options?: RviOptions): RviStream {
  const o = rviOptionsOf('RVI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInStdDevPeriod = orDefault(o.stdDevPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVI open', o.core);
  return rviOpenPositional(real, optInTimePeriod, optInStdDevPeriod, core);
}

/**
 * {@link rviOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link rvi}.
 *
 * @param real - Warm-up history. Source price/value series, canonically the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RviOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link rvi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rviLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { rviOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = rviOpenAndFill(series, {
 *   timePeriod: 14,
 *   stdDevPeriod: 10,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function rviOpenAndFill(real: ArrayLike<number>, options?: RviOptions): RviResult & { stream: RviStream } {
  const o = rviOptionsOf('RVI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInStdDevPeriod = orDefault(o.stdDevPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVI openAndFill', o.core);
  const capacity = fillCapacity(rviLookbackPositional(optInTimePeriod, optInStdDevPeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = rviOpenAndFillPositional(real, optInTimePeriod, optInStdDevPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
