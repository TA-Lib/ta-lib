// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, hvLookbackPositional, hvOptionsOf } from '../shared/hv.ts';
import type { HvOptions, HvResult } from '../shared/hv.ts';
import type { hv } from '../batch/hv.ts';

/**** Streaming API *****/

/**
 * A live HV stream: one value per closed bar, bit-identical to {@link hv} over the
 * same series. Open it with {@link hvOpen} or {@link hvOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/hv](https://ta-lib.org/functions/hv).
 */
export class HvStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInAnnualization: number = 0;
  /** @internal */
  shift: number = 0;
  /** @internal */
  periodTotal1: number = 0;
  /** @internal */
  periodTotal2: number = 0;
  /** @internal */
  peakTotal2: number = 0;
  /** @internal */
  prevPrice: number = 0;
  /** @internal */
  dPeriod: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  sqrtAnnual: number = 0;
  /** @internal */
  ringSize: number = 0;
  /** @internal */
  barsSinceReseed: number = 0;
  /** @internal */
  retRing_Idx: number = 0;
  /** @internal */
  maxIdx_retRing: number = 0;
  /** @internal */
  cb_retRing: Float64Array = new Float64Array(1);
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
  static of(core: Core): HvStream {
    return new HvStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link hv} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('HV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('HV update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HV update', 'real');
    }
    hvStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HV peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let price = 0;
    let ret = 0;
    let dev = 0;
    let meanDev = 0;
    let moment2 = 0;
    let j = 0;
    let barsSinceReseed = sp.barsSinceReseed;
    let cur_outReal = 0;
    let peakTotal2 = sp.peakTotal2;
    let periodTotal1 = sp.periodTotal1;
    let periodTotal2 = sp.periodTotal2;
    let prevPrice = sp.prevPrice;
    let shift = sp.shift;
    price = inReal;
    ret = 0.0;
    if (price > 0.0 && prevPrice > 0.0) {
      ret = Math.log(price / prevPrice);
    }
    dev = ret - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanDev = periodTotal1 * sp.invPeriod;
    moment2 = periodTotal2 - meanDev * periodTotal1;
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0) {
      dev = 0.0;
      for (j = sp.retRing_Idx; j < sp.ringSize; j += 1) {
        dev += sp.cb_retRing[j];
      }
      for (j = 0; j < sp.retRing_Idx; j += 1) {
        dev += sp.cb_retRing[j];
      }
      dev += ret;
      shift = dev * sp.invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = sp.retRing_Idx; j < sp.ringSize; j += 1) {
        dev = sp.cb_retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      for (j = 0; j < sp.retRing_Idx; j += 1) {
        dev = sp.cb_retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      dev = ret - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
      meanDev = periodTotal1 * sp.invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;
      if (moment2 < 1e-6 * periodTotal2) {
        shift = ret;
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = sp.retRing_Idx; j < sp.ringSize; j += 1) {
          dev = sp.cb_retRing[j] - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        for (j = 0; j < sp.retRing_Idx; j += 1) {
          dev = sp.cb_retRing[j] - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        meanDev = periodTotal1 * sp.invPeriod;
        moment2 = periodTotal2 - meanDev * periodTotal1;
      }
    }
    cur_outReal = (moment2 > 0.0) ? sp.sqrtAnnual * Math.sqrt(moment2 / (sp.dPeriod - 1.0)) : 0.0;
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
  clone(): HvStream {
    const c = new HvStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInAnnualization = this.optInAnnualization;
    c.shift = this.shift;
    c.periodTotal1 = this.periodTotal1;
    c.periodTotal2 = this.periodTotal2;
    c.peakTotal2 = this.peakTotal2;
    c.prevPrice = this.prevPrice;
    c.dPeriod = this.dPeriod;
    c.invPeriod = this.invPeriod;
    c.sqrtAnnual = this.sqrtAnnual;
    c.ringSize = this.ringSize;
    c.barsSinceReseed = this.barsSinceReseed;
    c.retRing_Idx = this.retRing_Idx;
    c.maxIdx_retRing = this.maxIdx_retRing;
    c.cb_retRing = this.cb_retRing.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function hvStepImpl(sp: HvStream, inReal: number): void {
  let price = 0;
  let ret = 0;
  let dev = 0;
  let meanDev = 0;
  let moment2 = 0;
  let j = 0;
  price = inReal;
  ret = 0.0;
  if (price > 0.0 && sp.prevPrice > 0.0) {
    ret = Math.log(price / sp.prevPrice);
  }
  sp.prevPrice = price;
  dev = ret - sp.shift;
  sp.periodTotal1 += dev;
  sp.periodTotal2 += dev * dev;
  sp.peakTotal2 = (sp.periodTotal2 > sp.peakTotal2) ? sp.periodTotal2 : sp.peakTotal2;
  meanDev = sp.periodTotal1 * sp.invPeriod;
  moment2 = sp.periodTotal2 - meanDev * sp.periodTotal1;
  sp.barsSinceReseed -= 1;
  if (moment2 < 0.01 * sp.peakTotal2 || sp.barsSinceReseed <= 0) {
    sp.barsSinceReseed = ((32 * sp.optInTimePeriod) | 0);
    dev = 0.0;
    for (j = sp.retRing_Idx; j < sp.ringSize; j += 1) {
      dev += sp.cb_retRing[j];
    }
    for (j = 0; j < sp.retRing_Idx; j += 1) {
      dev += sp.cb_retRing[j];
    }
    dev += ret;
    sp.shift = dev * sp.invPeriod;
    sp.periodTotal1 = 0.0;
    sp.periodTotal2 = 0.0;
    for (j = sp.retRing_Idx; j < sp.ringSize; j += 1) {
      dev = sp.cb_retRing[j] - sp.shift;
      sp.periodTotal1 += dev;
      sp.periodTotal2 += dev * dev;
    }
    for (j = 0; j < sp.retRing_Idx; j += 1) {
      dev = sp.cb_retRing[j] - sp.shift;
      sp.periodTotal1 += dev;
      sp.periodTotal2 += dev * dev;
    }
    dev = ret - sp.shift;
    sp.periodTotal1 += dev;
    sp.periodTotal2 += dev * dev;
    meanDev = sp.periodTotal1 * sp.invPeriod;
    moment2 = sp.periodTotal2 - meanDev * sp.periodTotal1;
    if (moment2 < 1e-6 * sp.periodTotal2) {
      sp.shift = ret;
      sp.periodTotal1 = 0.0;
      sp.periodTotal2 = 0.0;
      for (j = sp.retRing_Idx; j < sp.ringSize; j += 1) {
        dev = sp.cb_retRing[j] - sp.shift;
        sp.periodTotal1 += dev;
        sp.periodTotal2 += dev * dev;
      }
      for (j = 0; j < sp.retRing_Idx; j += 1) {
        dev = sp.cb_retRing[j] - sp.shift;
        sp.periodTotal1 += dev;
        sp.periodTotal2 += dev * dev;
      }
      meanDev = sp.periodTotal1 * sp.invPeriod;
      moment2 = sp.periodTotal2 - meanDev * sp.periodTotal1;
    }
    sp.peakTotal2 = sp.periodTotal2;
  }
  sp.cur_outReal = (moment2 > 0.0) ? sp.sqrtAnnual * Math.sqrt(moment2 / (sp.dPeriod - 1.0)) : 0.0;
  dev = sp.cb_retRing[sp.retRing_Idx] - sp.shift;
  sp.periodTotal1 -= dev;
  sp.periodTotal2 -= dev * dev;
  sp.cb_retRing[sp.retRing_Idx] = ret;
  sp.retRing_Idx = sp.retRing_Idx + 1;
  if (sp.retRing_Idx > sp.maxIdx_retRing) {
    sp.retRing_Idx = 0;
  }
}

function hvOpenImpl(
  sp: HvStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let shift = 0;
  let periodTotal1 = 0;
  let periodTotal2 = 0;
  let peakTotal2 = 0;
  let price = 0;
  let prevPrice = 0;
  let ret = 0;
  let dev = 0;
  let dPeriod = 0;
  let invPeriod = 0;
  let meanDev = 0;
  let moment2 = 0;
  let sqrtAnnual = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let ringSize = 0;
  let barsSinceReseed = 0;
  let retRing!: Float64Array;
  let retRing_Idx = 0;
  let maxIdx_retRing = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if (!(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The returns before the current bar's, oldest at retRing_Idx. */
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  ringSize = optInTimePeriod - 1;
  if (ringSize < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  retRing = new Float64Array(ringSize);
  maxIdx_retRing = ringSize - 1;
  retRing_Idx = 0;
  dPeriod = optInTimePeriod;
  invPeriod = 1.0 / dPeriod;
  sqrtAnnual = Math.sqrt(optInAnnualization);
  prevPrice = inReal[startIdx - optInTimePeriod];
  price = inReal[startIdx - optInTimePeriod + 1];
  ret = 0.0;
  if (price > 0.0 && prevPrice > 0.0) {
    ret = Math.log(price / prevPrice);
  }
  shift = ret;
  periodTotal1 = 0.0;
  periodTotal2 = 0.0;
  i = startIdx - optInTimePeriod + 1;
  for (j = 0; j < ringSize; j += 1) {
    price = inReal[i + j];
    ret = (price > 0.0 && prevPrice > 0.0) ? Math.log(price / prevPrice) : 0.0;
    prevPrice = price;
    retRing[j] = ret;
  }
  /* A loop of its own: clang spills the totals around every log() call. */
  for (j = 0; j < ringSize; j += 1) {
    dev = retRing[j] - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakTotal2 = periodTotal2;
  do {
    price = inReal[i];
    ret = 0.0;
    if (price > 0.0 && prevPrice > 0.0) {
      ret = Math.log(price / prevPrice);
    }
    prevPrice = price;
    dev = ret - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanDev = periodTotal1 * invPeriod;
    moment2 = periodTotal2 - meanDev * periodTotal1;
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      dev = 0.0;
      for (j = retRing_Idx; j < ringSize; j += 1) {
        dev += retRing[j];
      }
      for (j = 0; j < retRing_Idx; j += 1) {
        dev += retRing[j];
      }
      dev += ret;
      shift = dev * invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = retRing_Idx; j < ringSize; j += 1) {
        dev = retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      for (j = 0; j < retRing_Idx; j += 1) {
        dev = retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      dev = ret - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
      meanDev = periodTotal1 * invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;
      if (moment2 < 1e-6 * periodTotal2) {
        shift = ret;
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = retRing_Idx; j < ringSize; j += 1) {
          dev = retRing[j] - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        for (j = 0; j < retRing_Idx; j += 1) {
          dev = retRing[j] - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        meanDev = periodTotal1 * invPeriod;
        moment2 = periodTotal2 - meanDev * periodTotal1;
      }
      peakTotal2 = periodTotal2;
    }
    outReal[((outIdx++ * outStride) | 0)] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
    dev = retRing[retRing_Idx] - shift;
    periodTotal1 -= dev;
    periodTotal2 -= dev * dev;
    retRing[retRing_Idx] = ret;
    retRing_Idx++;
    if (retRing_Idx > maxIdx_retRing) {
      retRing_Idx = 0;
    }
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_retRing = maxIdx_retRing + 1;
  if (capCb_retRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInAnnualization = optInAnnualization;
  sp.shift = shift;
  sp.periodTotal1 = periodTotal1;
  sp.periodTotal2 = periodTotal2;
  sp.peakTotal2 = peakTotal2;
  sp.prevPrice = prevPrice;
  sp.dPeriod = dPeriod;
  sp.invPeriod = invPeriod;
  sp.sqrtAnnual = sqrtAnnual;
  sp.ringSize = ringSize;
  sp.barsSinceReseed = barsSinceReseed;
  sp.retRing_Idx = retRing_Idx;
  sp.maxIdx_retRing = maxIdx_retRing;
  sp.cb_retRing = retRing;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function hvOpenSinkFrame(
  sp: HvStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let shift = 0;
  let periodTotal1 = 0;
  let periodTotal2 = 0;
  let peakTotal2 = 0;
  let price = 0;
  let prevPrice = 0;
  let ret = 0;
  let dev = 0;
  let dPeriod = 0;
  let invPeriod = 0;
  let meanDev = 0;
  let moment2 = 0;
  let sqrtAnnual = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let ringSize = 0;
  let barsSinceReseed = 0;
  let retRing!: Float64Array;
  let retRing_Idx = 0;
  let maxIdx_retRing = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if (!(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The returns before the current bar's, oldest at retRing_Idx. */
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  ringSize = optInTimePeriod - 1;
  if (ringSize < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  retRing = new Float64Array(ringSize);
  maxIdx_retRing = ringSize - 1;
  retRing_Idx = 0;
  dPeriod = optInTimePeriod;
  invPeriod = 1.0 / dPeriod;
  sqrtAnnual = Math.sqrt(optInAnnualization);
  prevPrice = inReal[startIdx - optInTimePeriod];
  price = inReal[startIdx - optInTimePeriod + 1];
  ret = 0.0;
  if (price > 0.0 && prevPrice > 0.0) {
    ret = Math.log(price / prevPrice);
  }
  shift = ret;
  periodTotal1 = 0.0;
  periodTotal2 = 0.0;
  i = startIdx - optInTimePeriod + 1;
  for (j = 0; j < ringSize; j += 1) {
    price = inReal[i + j];
    ret = (price > 0.0 && prevPrice > 0.0) ? Math.log(price / prevPrice) : 0.0;
    prevPrice = price;
    retRing[j] = ret;
  }
  /* A loop of its own: clang spills the totals around every log() call. */
  for (j = 0; j < ringSize; j += 1) {
    dev = retRing[j] - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakTotal2 = periodTotal2;
  while (i < endIdx) {
    price = inReal[i];
    ret = 0.0;
    if (price > 0.0 && prevPrice > 0.0) {
      ret = Math.log(price / prevPrice);
    }
    prevPrice = price;
    dev = ret - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanDev = periodTotal1 * invPeriod;
    moment2 = periodTotal2 - meanDev * periodTotal1;
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      dev = 0.0;
      for (j = retRing_Idx; j < ringSize; j += 1) {
        dev += retRing[j];
      }
      for (j = 0; j < retRing_Idx; j += 1) {
        dev += retRing[j];
      }
      dev += ret;
      shift = dev * invPeriod;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = retRing_Idx; j < ringSize; j += 1) {
        dev = retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      for (j = 0; j < retRing_Idx; j += 1) {
        dev = retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      dev = ret - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
      meanDev = periodTotal1 * invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;
      if (moment2 < 1e-6 * periodTotal2) {
        shift = ret;
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = retRing_Idx; j < ringSize; j += 1) {
          dev = retRing[j] - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        for (j = 0; j < retRing_Idx; j += 1) {
          dev = retRing[j] - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        meanDev = periodTotal1 * invPeriod;
        moment2 = periodTotal2 - meanDev * periodTotal1;
      }
      peakTotal2 = periodTotal2;
    }
    outIdx += 1;
    dev = retRing[retRing_Idx] - shift;
    periodTotal1 -= dev;
    periodTotal2 -= dev * dev;
    retRing[retRing_Idx] = ret;
    retRing_Idx++;
    if (retRing_Idx > maxIdx_retRing) {
      retRing_Idx = 0;
    }
    i += 1;
  }
  price = inReal[i];
  ret = 0.0;
  if (price > 0.0 && prevPrice > 0.0) {
    ret = Math.log(price / prevPrice);
  }
  prevPrice = price;
  dev = ret - shift;
  periodTotal1 += dev;
  periodTotal2 += dev * dev;
  peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
  meanDev = periodTotal1 * invPeriod;
  moment2 = periodTotal2 - meanDev * periodTotal1;
  barsSinceReseed -= 1;
  if (moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0) {
    barsSinceReseed = ((32 * optInTimePeriod) | 0);
    dev = 0.0;
    for (j = retRing_Idx; j < ringSize; j += 1) {
      dev += retRing[j];
    }
    for (j = 0; j < retRing_Idx; j += 1) {
      dev += retRing[j];
    }
    dev += ret;
    shift = dev * invPeriod;
    periodTotal1 = 0.0;
    periodTotal2 = 0.0;
    for (j = retRing_Idx; j < ringSize; j += 1) {
      dev = retRing[j] - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
    }
    for (j = 0; j < retRing_Idx; j += 1) {
      dev = retRing[j] - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
    }
    dev = ret - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
    meanDev = periodTotal1 * invPeriod;
    moment2 = periodTotal2 - meanDev * periodTotal1;
    if (moment2 < 1e-6 * periodTotal2) {
      shift = ret;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = retRing_Idx; j < ringSize; j += 1) {
        dev = retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      for (j = 0; j < retRing_Idx; j += 1) {
        dev = retRing[j] - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      meanDev = periodTotal1 * invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;
    }
    peakTotal2 = periodTotal2;
  }
  outReal[0] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
  outIdx += 1;
  dev = retRing[retRing_Idx] - shift;
  periodTotal1 -= dev;
  periodTotal2 -= dev * dev;
  retRing[retRing_Idx] = ret;
  retRing_Idx++;
  if (retRing_Idx > maxIdx_retRing) {
    retRing_Idx = 0;
  }
  i += 1;
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_retRing = maxIdx_retRing + 1;
  if (capCb_retRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInAnnualization = optInAnnualization;
  sp.shift = shift;
  sp.periodTotal1 = periodTotal1;
  sp.periodTotal2 = periodTotal2;
  sp.peakTotal2 = peakTotal2;
  sp.prevPrice = prevPrice;
  sp.dPeriod = dPeriod;
  sp.invPeriod = invPeriod;
  sp.sqrtAnnual = sqrtAnnual;
  sp.ringSize = ringSize;
  sp.barsSinceReseed = barsSinceReseed;
  sp.retRing_Idx = retRing_Idx;
  sp.maxIdx_retRing = maxIdx_retRing;
  sp.cb_retRing = retRing;
  sp.cur_outReal = outReal[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function hvOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): HvStream {
  const sp = HvStream.of(core);
  const retCode = hvOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HV openAndFill', inReal.length, startIdx, hvLookbackPositional(optInTimePeriod, optInAnnualization, core));
  }
  if (retCode === RetCode.BAD_PARAM && hvLookbackPositional(optInTimePeriod, optInAnnualization, core) < 0) {
    throw rejectedParams('HV openAndFill', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  throw streamFailure('HV openAndFill', retCode);
}

/** @internal */
export function hvOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
): HvStream {
  const sp = HvStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = hvOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, sink_outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HV open', inReal.length, startIdx, hvLookbackPositional(optInTimePeriod, optInAnnualization, core));
  }
  if (retCode === RetCode.BAD_PARAM && hvLookbackPositional(optInTimePeriod, optInAnnualization, core) < 0) {
    throw rejectedParams('HV open', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  throw streamFailure('HV open', retCode);
}

/** @internal */
export function hvOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInAnnualization: number,
  core: Core = Core.DEFAULT,
): HvStream {
  optInTimePeriod = requireInt32('HV open', 'timePeriod', optInTimePeriod);
  optInAnnualization = requireReal('HV open', 'annualization', optInAnnualization);
  requireArgument('HV open', 'real', inReal);
  requireHistory('HV open', 'real', inReal.length);
  return hvOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInAnnualization);
}

/** @internal */
export function hvOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInAnnualization: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): HvStream {
  optInTimePeriod = requireInt32('HV openAndFill', 'timePeriod', optInTimePeriod);
  optInAnnualization = requireReal('HV openAndFill', 'annualization', optInAnnualization);
  requireArgument('HV openAndFill', 'real', inReal);
  requireHistory('HV openAndFill', 'real', inReal.length);
  const guardLookback = hvLookbackPositional(optInTimePeriod, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('HV openAndFill', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  const guardOutLen = openFillCount('HV openAndFill', inReal.length, guardLookback);
  requireOutput('HV openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('HV openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('HV openAndFill', 'outReal', 'real');
  }
  return hvOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInAnnualization, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live HV stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link hv} there.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HvOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `hvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number or a parameter outside its
 *   range.
 *
 * @example
 * ```ts
 * import { hvOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = hvOpen(series, { timePeriod: 20, annualization: 252 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function hvOpen(real: ArrayLike<number>, options?: HvOptions): HvStream {
  const o = hvOptionsOf('HV open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('HV open', o.core);
  return hvOpenPositional(real, optInTimePeriod, optInAnnualization, core);
}

/**
 * {@link hvOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link hv}.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link HvOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link hv} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `hvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { hvOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = hvOpenAndFill(series, {
 *   timePeriod: 20,
 *   annualization: 252,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function hvOpenAndFill(real: ArrayLike<number>, options?: HvOptions): HvResult & { stream: HvStream } {
  const o = hvOptionsOf('HV openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('HV openAndFill', o.core);
  const capacity = fillCapacity(hvLookbackPositional(optInTimePeriod, optInAnnualization, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = hvOpenAndFillPositional(real, optInTimePeriod, optInAnnualization, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
