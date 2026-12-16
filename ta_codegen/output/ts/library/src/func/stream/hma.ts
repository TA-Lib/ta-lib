// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { wmaLookbackPositional } from '../shared/wma.ts';
import { PARAM_RANGES, hmaLookbackPositional, hmaOptionsOf } from '../shared/hma.ts';
import type { HmaOptions, HmaResult } from '../shared/hma.ts';
import type { hma } from '../batch/hma.ts';

/**** Streaming API *****/

/* Using hma_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live HMA stream: one value per closed bar, bit-identical to {@link hma} over
 * the same series. Open it with {@link hmaOpen} or {@link hmaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/hma](https://ta-lib.org/functions/hma).
 */
export class HmaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  dividerFull: number = 0;
  /** @internal */
  periodSubFull: number = 0;
  /** @internal */
  periodSumFull: number = 0;
  /** @internal */
  trailingFull: number = 0;
  /** @internal */
  lookbackFull: number = 0;
  /** @internal */
  barsUntilAnchorFull: number = 0;
  /** @internal */
  halfPeriod: number = 0;
  /** @internal */
  sqrtPeriod: number = 0;
  /** @internal */
  ringSize: number = 0;
  /** @internal */
  dividerHalf: number = 0;
  /** @internal */
  dividerSqrt: number = 0;
  /** @internal */
  periodSumHalf: number = 0;
  /** @internal */
  subHalf: number = 0;
  /** @internal */
  periodSubSqrt: number = 0;
  /** @internal */
  periodSumSqrt: number = 0;
  /** @internal */
  lookbackHalf: number = 0;
  /** @internal */
  barsUntilAnchorHalf: number = 0;
  /** @internal */
  barsUntilAnchorSqrt: number = 0;
  /** @internal */
  dRing_Idx: number = 0;
  /** @internal */
  maxIdx_dRing: number = 0;
  /** @internal */
  ringPos_trailingIdxFull: number = 0;
  /** @internal */
  ringCap_trailingIdxFull: number = 0;
  /** @internal */
  ring_trailingIdxFull_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  winPos_jFull: number = 0;
  /** @internal */
  winCap_jFull: number = 1;
  /** @internal */
  win_jFull_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  ringPos_trailingIdxHalf: number = 0;
  /** @internal */
  ringCap_trailingIdxHalf: number = 0;
  /** @internal */
  ring_trailingIdxHalf_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  winPos_jHalf: number = 0;
  /** @internal */
  winCap_jHalf: number = 1;
  /** @internal */
  win_jHalf_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cb_dRing: Float64Array = new Float64Array(1);
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): HmaStream {
    return new HmaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link hma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('HMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('HMA update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HMA update', 'real');
    }
    hmaStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
      let tempReal = 0;
      let fullOut = 0;
      let jFull = 0;
      let tempReal2 = 0;
      let rw = 0;
      let barsUntilAnchorFull = sp.barsUntilAnchorFull;
      let periodSubFull = sp.periodSubFull;
      let periodSumFull = sp.periodSumFull;
      let trailingFull = sp.trailingFull;
      let pkSlot0 = -1;
      let pkVal0 = 0;
      let pkIdx0 = 0;
      pkSlot0 = sp.winPos_jFull;
      pkVal0 = inReal;
      tempReal = inReal;
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
          pkIdx0 = (sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull;
          tempReal2 = (pkIdx0 !== pkSlot0) ? sp.win_jFull_inReal[pkIdx0] : pkVal0;
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumFull -= periodSubFull - tempReal * sp.optInTimePeriod;
        periodSubFull += tempReal - trailingFull;
      }
      fullOut = periodSumFull / sp.dividerFull;
      cur_outReal = 2.0 * tempReal - fullOut;
    } else {
      let tempReal = 0;
      let fullOut = 0;
      let halfOut = 0;
      let diffReal = 0;
      let jFull = 0;
      let jHalf = 0;
      let q = 0;
      let ringWalk = 0;
      let tempReal2 = 0;
      let windowSum = 0;
      let rw = 0;
      let barsUntilAnchorFull = sp.barsUntilAnchorFull;
      let barsUntilAnchorHalf = sp.barsUntilAnchorHalf;
      let barsUntilAnchorSqrt = sp.barsUntilAnchorSqrt;
      let dRing_Idx = sp.dRing_Idx;
      let periodSubFull = sp.periodSubFull;
      let periodSubSqrt = sp.periodSubSqrt;
      let periodSumFull = sp.periodSumFull;
      let periodSumHalf = sp.periodSumHalf;
      let periodSumSqrt = sp.periodSumSqrt;
      let subHalf = sp.subHalf;
      let pkSlot0 = -1;
      let pkVal0 = 0;
      let pkSlot1 = -1;
      let pkVal1 = 0;
      let pkIdx0 = 0;
      let pkIdx1 = 0;
      pkSlot0 = sp.winPos_jFull;
      pkVal0 = inReal;
      pkSlot1 = sp.winPos_jHalf;
      pkVal1 = inReal;
      tempReal = inReal;
      tempReal2 = sp.ring_trailingIdxFull_inReal[sp.ringPos_trailingIdxFull];
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
         * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
         */
        windowSum = 0.0;
        rw = 1.0;
        for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
          pkIdx0 = (sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull;
          tempReal2 = (pkIdx0 !== pkSlot0) ? sp.win_jFull_inReal[pkIdx0] : pkVal0;
          windowSum += tempReal2 * rw;
          rw += 1;
        }
      } else {
        /* Each stage steps its total itself and divides a copy: a C# stream
         * reloads a total it divides after this branch, and a stepped copy
         * lengthens the open loop's chain.
         */
        periodSumFull -= periodSubFull - tempReal * sp.optInTimePeriod;
        windowSum = periodSumFull;
        periodSubFull += tempReal - tempReal2;
      }
      fullOut = windowSum / sp.dividerFull;
      tempReal2 = sp.ring_trailingIdxHalf_inReal[sp.ringPos_trailingIdxHalf];
      barsUntilAnchorHalf -= 1;
      if (barsUntilAnchorHalf <= 0) {
        windowSum = 0.0;
        rw = 1.0;
        for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
          pkIdx1 = (sp.winPos_jHalf + sp.winCap_jHalf - jHalf >= sp.winCap_jHalf) ? sp.winPos_jHalf + sp.winCap_jHalf - jHalf - sp.winCap_jHalf : sp.winPos_jHalf + sp.winCap_jHalf - jHalf;
          tempReal2 = (pkIdx1 !== pkSlot1) ? sp.win_jHalf_inReal[pkIdx1] : pkVal1;
          windowSum += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumHalf -= subHalf - tempReal * sp.halfPeriod;
        windowSum = periodSumHalf;
        subHalf += tempReal - tempReal2;
      }
      halfOut = windowSum / sp.dividerHalf;
      diffReal = 2.0 * halfOut - fullOut;
      /* The outer WMA consumes a DERIVED series that is never
       * materialised, so its rescan walks the de-lag ring: the slots after
       * dRing_Idx (which holds the departing value) and diffReal are the
       * whole window. Oldest first, weight counting up from 1 -- the
       * priming order above.
       */
      barsUntilAnchorSqrt -= 1;
      if (barsUntilAnchorSqrt <= 0) {
        windowSum = 0.0;
        rw = 1.0;
        ringWalk = dRing_Idx;
        for (q = 1; q < sp.ringSize; q += 1) {
          ringWalk += 1;
          if (ringWalk >= sp.ringSize) {
            ringWalk = 0;
          }
          tempReal2 = sp.cb_dRing[ringWalk];
          windowSum += tempReal2 * rw;
          rw += 1;
        }
        windowSum += diffReal * sp.sqrtPeriod;
      } else {
        periodSumSqrt -= periodSubSqrt - diffReal * sp.sqrtPeriod;
        windowSum = periodSumSqrt;
        periodSubSqrt += diffReal - sp.cb_dRing[dRing_Idx];
      }
      cur_outReal = windowSum / sp.dividerSqrt;
    }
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
  clone(): HmaStream {
    const c = new HmaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.dividerFull = this.dividerFull;
    c.periodSubFull = this.periodSubFull;
    c.periodSumFull = this.periodSumFull;
    c.trailingFull = this.trailingFull;
    c.lookbackFull = this.lookbackFull;
    c.barsUntilAnchorFull = this.barsUntilAnchorFull;
    c.halfPeriod = this.halfPeriod;
    c.sqrtPeriod = this.sqrtPeriod;
    c.ringSize = this.ringSize;
    c.dividerHalf = this.dividerHalf;
    c.dividerSqrt = this.dividerSqrt;
    c.periodSumHalf = this.periodSumHalf;
    c.subHalf = this.subHalf;
    c.periodSubSqrt = this.periodSubSqrt;
    c.periodSumSqrt = this.periodSumSqrt;
    c.lookbackHalf = this.lookbackHalf;
    c.barsUntilAnchorHalf = this.barsUntilAnchorHalf;
    c.barsUntilAnchorSqrt = this.barsUntilAnchorSqrt;
    c.dRing_Idx = this.dRing_Idx;
    c.maxIdx_dRing = this.maxIdx_dRing;
    c.ringPos_trailingIdxFull = this.ringPos_trailingIdxFull;
    c.ringCap_trailingIdxFull = this.ringCap_trailingIdxFull;
    c.ring_trailingIdxFull_inReal = this.ring_trailingIdxFull_inReal.slice();
    c.winPos_jFull = this.winPos_jFull;
    c.winCap_jFull = this.winCap_jFull;
    c.win_jFull_inReal = this.win_jFull_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.ringPos_trailingIdxHalf = this.ringPos_trailingIdxHalf;
    c.ringCap_trailingIdxHalf = this.ringCap_trailingIdxHalf;
    c.ring_trailingIdxHalf_inReal = this.ring_trailingIdxHalf_inReal.slice();
    c.winPos_jHalf = this.winPos_jHalf;
    c.winCap_jHalf = this.winCap_jHalf;
    c.win_jHalf_inReal = this.win_jHalf_inReal.slice();
    c.cb_dRing = this.cb_dRing.slice();
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function hmaStepImpl(sp: HmaStream, inReal: number): void {
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let tempReal2 = 0;
    let rw = 0;
    let ringPosL_trailingIdxFull = 0;
    let ringCapL_trailingIdxFull = 0;
    sp.win_jFull_inReal[sp.winPos_jFull] = inReal;
    tempReal = inReal;
    sp.barsUntilAnchorFull -= 1;
    if (sp.barsUntilAnchorFull <= 0) {
      sp.barsUntilAnchorFull = ((6 * sp.optInTimePeriod) | 0);
      sp.periodSubFull = 0.0;
      sp.periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = sp.win_jFull_inReal[(sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull];
        sp.periodSubFull += tempReal2;
        sp.periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    } else {
      sp.periodSumFull -= sp.periodSubFull - tempReal * sp.optInTimePeriod;
      sp.periodSubFull += tempReal - sp.trailingFull;
    }
    sp.trailingFull = sp.ring_trailingIdxFull_inReal[sp.ringPos_trailingIdxFull];
    fullOut = sp.periodSumFull / sp.dividerFull;
    sp.cur_outReal = 2.0 * tempReal - fullOut;
    ringCapL_trailingIdxFull = sp.ringCap_trailingIdxFull;
    ringPosL_trailingIdxFull = sp.ringPos_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal[ringPosL_trailingIdxFull] = inReal;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull + 1;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull & (ringPosL_trailingIdxFull - ringCapL_trailingIdxFull >> 31);
    sp.ringPos_trailingIdxFull = ringPosL_trailingIdxFull;
    sp.winPos_jFull = sp.winPos_jFull + 1;
    if (sp.winPos_jFull >= sp.winCap_jFull) {
      sp.winPos_jFull = 0;
    }
  } else {
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let tempReal2 = 0;
    let windowSub = 0;
    let windowSum = 0;
    let rw = 0;
    let ringPosL_trailingIdxFull = 0;
    let ringPosL_trailingIdxHalf = 0;
    let ringCapL_trailingIdxFull = 0;
    let ringCapL_trailingIdxHalf = 0;
    sp.win_jFull_inReal[sp.winPos_jFull] = inReal;
    sp.win_jHalf_inReal[sp.winPos_jHalf] = inReal;
    tempReal = inReal;
    tempReal2 = sp.ring_trailingIdxFull_inReal[sp.ringPos_trailingIdxFull];
    sp.barsUntilAnchorFull -= 1;
    if (sp.barsUntilAnchorFull <= 0) {
      sp.barsUntilAnchorFull = ((6 * sp.optInTimePeriod) | 0);
      /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
       * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
       */
      windowSub = 0.0;
      windowSum = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = sp.win_jFull_inReal[(sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull];
        windowSub += tempReal2;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      sp.periodSubFull = windowSub;
      sp.periodSumFull = windowSum;
    } else {
      /* Each stage steps its total itself and divides a copy: a C# stream
       * reloads a total it divides after this branch, and a stepped copy
       * lengthens the open loop's chain.
       */
      sp.periodSumFull -= sp.periodSubFull - tempReal * sp.optInTimePeriod;
      windowSum = sp.periodSumFull;
      sp.periodSubFull += tempReal - tempReal2;
    }
    fullOut = windowSum / sp.dividerFull;
    tempReal2 = sp.ring_trailingIdxHalf_inReal[sp.ringPos_trailingIdxHalf];
    sp.barsUntilAnchorHalf -= 1;
    if (sp.barsUntilAnchorHalf <= 0) {
      sp.barsUntilAnchorHalf = ((6 * sp.halfPeriod) | 0);
      windowSub = 0.0;
      windowSum = 0.0;
      rw = 1.0;
      for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
        tempReal2 = sp.win_jHalf_inReal[(sp.winPos_jHalf + sp.winCap_jHalf - jHalf >= sp.winCap_jHalf) ? sp.winPos_jHalf + sp.winCap_jHalf - jHalf - sp.winCap_jHalf : sp.winPos_jHalf + sp.winCap_jHalf - jHalf];
        windowSub += tempReal2;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      sp.subHalf = windowSub;
      sp.periodSumHalf = windowSum;
    } else {
      sp.periodSumHalf -= sp.subHalf - tempReal * sp.halfPeriod;
      windowSum = sp.periodSumHalf;
      sp.subHalf += tempReal - tempReal2;
    }
    halfOut = windowSum / sp.dividerHalf;
    diffReal = 2.0 * halfOut - fullOut;
    /* The outer WMA consumes a DERIVED series that is never
     * materialised, so its rescan walks the de-lag ring: the slots after
     * dRing_Idx (which holds the departing value) and diffReal are the
     * whole window. Oldest first, weight counting up from 1 -- the
     * priming order above.
     */
    sp.barsUntilAnchorSqrt -= 1;
    if (sp.barsUntilAnchorSqrt <= 0) {
      sp.barsUntilAnchorSqrt = ((6 * sp.sqrtPeriod) | 0);
      windowSub = 0.0;
      windowSum = 0.0;
      rw = 1.0;
      ringWalk = sp.dRing_Idx;
      for (q = 1; q < sp.ringSize; q += 1) {
        ringWalk += 1;
        if (ringWalk >= sp.ringSize) {
          ringWalk = 0;
        }
        tempReal2 = sp.cb_dRing[ringWalk];
        windowSub += tempReal2;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      windowSub += diffReal;
      windowSum += diffReal * sp.sqrtPeriod;
      sp.periodSubSqrt = windowSub;
      sp.periodSumSqrt = windowSum;
    } else {
      sp.periodSumSqrt -= sp.periodSubSqrt - diffReal * sp.sqrtPeriod;
      windowSum = sp.periodSumSqrt;
      sp.periodSubSqrt += diffReal - sp.cb_dRing[sp.dRing_Idx];
    }
    sp.cb_dRing[sp.dRing_Idx] = diffReal;
    sp.dRing_Idx = sp.dRing_Idx + 1;
    if (sp.dRing_Idx > sp.maxIdx_dRing) {
      sp.dRing_Idx = 0;
    }
    sp.cur_outReal = windowSum / sp.dividerSqrt;
    ringCapL_trailingIdxFull = sp.ringCap_trailingIdxFull;
    ringPosL_trailingIdxFull = sp.ringPos_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal[ringPosL_trailingIdxFull] = inReal;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull + 1;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull & (ringPosL_trailingIdxFull - ringCapL_trailingIdxFull >> 31);
    sp.ringPos_trailingIdxFull = ringPosL_trailingIdxFull;
    ringCapL_trailingIdxHalf = sp.ringCap_trailingIdxHalf;
    ringPosL_trailingIdxHalf = sp.ringPos_trailingIdxHalf;
    sp.ring_trailingIdxHalf_inReal[ringPosL_trailingIdxHalf] = inReal;
    ringPosL_trailingIdxHalf = ringPosL_trailingIdxHalf + 1;
    ringPosL_trailingIdxHalf = ringPosL_trailingIdxHalf & (ringPosL_trailingIdxHalf - ringCapL_trailingIdxHalf >> 31);
    sp.ringPos_trailingIdxHalf = ringPosL_trailingIdxHalf;
    sp.winPos_jFull = sp.winPos_jFull + 1;
    if (sp.winPos_jFull >= sp.winCap_jFull) {
      sp.winPos_jFull = 0;
    }
    sp.winPos_jHalf = sp.winPos_jHalf + 1;
    if (sp.winPos_jHalf >= sp.winCap_jHalf) {
      sp.winPos_jHalf = 0;
    }
  }
}

function hmaOpenImpl(
  sp: HmaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === 1) {
    let fillLb = hmaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.dividerFull = 0;
    sp.periodSubFull = 0;
    sp.periodSumFull = 0;
    sp.trailingFull = 0;
    sp.lookbackFull = 0;
    sp.barsUntilAnchorFull = 0;
    sp.halfPeriod = 0;
    sp.sqrtPeriod = 0;
    sp.ringSize = 0;
    sp.dividerHalf = 0;
    sp.dividerSqrt = 0;
    sp.periodSumHalf = 0;
    sp.subHalf = 0;
    sp.periodSubSqrt = 0;
    sp.periodSumSqrt = 0;
    sp.lookbackHalf = 0;
    sp.barsUntilAnchorHalf = 0;
    sp.barsUntilAnchorSqrt = 0;
    sp.dRing_Idx = 0;
    sp.maxIdx_dRing = 0;
    sp.ringPos_trailingIdxFull = 0;
    sp.ringCap_trailingIdxFull = 0;
    sp.ring_trailingIdxFull_inReal = new Float64Array(1);
    sp.winPos_jFull = 0;
    sp.winCap_jFull = 1;
    sp.win_jFull_inReal = new Float64Array(1);
    sp.ringPos_trailingIdxHalf = 0;
    sp.ringCap_trailingIdxHalf = 0;
    sp.ring_trailingIdxHalf_inReal = new Float64Array(1);
    sp.winPos_jHalf = 0;
    sp.winCap_jHalf = 1;
    sp.win_jHalf_inReal = new Float64Array(1);
    sp.cb_dRing = new Float64Array(1);
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    if (outStride === 0) {
      outReal[0] = inReal[historyLen - 1];
    } else {
      for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
        outReal[fillIdx] = inReal[fillLb + fillIdx];
      }
    }
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod === 2 || optInTimePeriod === 3) {
    let lookbackTotal = 0;
    let lookbackSqrt = 0;
    let halfPeriod = 0;
    let sqrtPeriod = 0;
    let ringSize = 0;
    let wmaStartIdx = 0;
    let today = 0;
    let outIdx = 0;
    let dividerFull = 0;
    let dividerHalf = 0;
    let dividerSqrt = 0;
    let trailingIdxFull = 0;
    let periodSubFull = 0;
    let periodSumFull = 0;
    let trailingFull = 0;
    let periodSumHalf = 0;
    let subHalf = 0;
    let periodSubSqrt = 0;
    let periodSumSqrt = 0;
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let lookbackFull = 0;
    let lookbackHalf = 0;
    let barsUntilAnchorFull = 0;
    let barsUntilAnchorHalf = 0;
    let barsUntilAnchorSqrt = 0;
    let tempReal2 = 0;
    let rw = 0;
    let dRing_Idx = 0;
    let maxIdx_dRing = 0;
    /* Double: an integer weight slows the Rust loop. */
    halfPeriod = ((optInTimePeriod / 2) | 0);
    sqrtPeriod = (Math.sqrt(optInTimePeriod) | 0);
    lookbackSqrt = wmaLookbackPositional(sqrtPeriod, core);
    lookbackTotal = wmaLookbackPositional(optInTimePeriod, core) + lookbackSqrt;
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
      return RetCode.INSUFFICIENT_HISTORY;
    }
    /* The two price WMAs are anchored where the first de-lagged value is
     * needed: lookbackSqrt bars before the first requested output.
     * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
     */
    wmaStartIdx = startIdx - lookbackSqrt;
    dividerFull = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
    /* Each WMA stage counts its first bar as due for a re-anchor, as TA_WMA
     * does: the window scan also primes the totals.
     */
    lookbackFull = optInTimePeriod - 1;
    periodSubFull = 0.0;
    periodSumFull = 0.0;
    trailingIdxFull = wmaStartIdx - lookbackFull;
    barsUntilAnchorFull = 1;
    trailingFull = 0.0;
    outIdx = 0;
    /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
     * param so the stream analyzer sees a param-pure dual-mode split.
     */
    /* Degenerate regime, optInTimePeriod 2 or 3 only: halfPeriod and
     * sqrtPeriod are both 1, and a period-1 WMA is the identity (TA_WMA's
     * own short-circuit). The whole formula collapses to
     *    HMA[t] = 2*price[t] - WMA(price, n)[t]
     * with no de-lag ring at all. In-place note: the output store lands on
     * the SAME slot the trailing read just consumed (zero margin), so the
     * read stays ordered before the store.
     */
    for (today = startIdx; today <= endIdx; today += 1) {
      tempReal = inReal[today];
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        barsUntilAnchorFull = ((6 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumFull -= periodSubFull - tempReal * optInTimePeriod;
        periodSubFull += tempReal - trailingFull;
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      outReal[((outIdx++ * outStride) | 0)] = 2.0 * tempReal - fullOut;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    const cap_trailingIdxFull = today - trailingIdxFull;
    if (cap_trailingIdxFull < 1 || cap_trailingIdxFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdxFull = cap_trailingIdxFull > 0 ? cap_trailingIdxFull : 1;
    const capRing_trailingIdxFull_inReal = new Float64Array(allocN_trailingIdxFull);
    capRing_trailingIdxFull_inReal.set(inReal.subarray(historyLen - cap_trailingIdxFull, historyLen), 0);
    const cap_jFull = lookbackFull + 1;
    if (cap_jFull < 1 || cap_jFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const capWin_jFull_inReal = inReal.slice(historyLen - cap_jFull, historyLen);
    sp.optInTimePeriod = optInTimePeriod;
    sp.dividerFull = dividerFull;
    sp.periodSubFull = periodSubFull;
    sp.periodSumFull = periodSumFull;
    sp.trailingFull = trailingFull;
    sp.lookbackFull = lookbackFull;
    sp.barsUntilAnchorFull = barsUntilAnchorFull;
    sp.halfPeriod = halfPeriod;
    sp.sqrtPeriod = sqrtPeriod;
    sp.ringSize = ringSize;
    sp.dividerHalf = dividerHalf;
    sp.dividerSqrt = dividerSqrt;
    sp.periodSumHalf = periodSumHalf;
    sp.subHalf = subHalf;
    sp.periodSubSqrt = periodSubSqrt;
    sp.periodSumSqrt = periodSumSqrt;
    sp.lookbackHalf = lookbackHalf;
    sp.barsUntilAnchorHalf = barsUntilAnchorHalf;
    sp.barsUntilAnchorSqrt = barsUntilAnchorSqrt;
    sp.dRing_Idx = dRing_Idx;
    sp.maxIdx_dRing = maxIdx_dRing;
    sp.ringPos_trailingIdxFull = 0;
    sp.ringCap_trailingIdxFull = cap_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal = capRing_trailingIdxFull_inReal;
    sp.winPos_jFull = 0;
    sp.winCap_jFull = cap_jFull;
    sp.win_jFull_inReal = capWin_jFull_inReal;
    sp.ring_trailingIdxHalf_inReal = new Float64Array(1);
    sp.win_jHalf_inReal = new Float64Array(1);
    sp.cb_dRing = new Float64Array(1);
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
    let lookbackTotal = 0;
    let lookbackSqrt = 0;
    let halfPeriod = 0;
    let sqrtPeriod = 0;
    let ringSize = 0;
    let wmaStartIdx = 0;
    let today = 0;
    let outIdx = 0;
    let dividerFull = 0;
    let dividerHalf = 0;
    let dividerSqrt = 0;
    let trailingIdxFull = 0;
    let trailingIdxHalf = 0;
    let periodSubFull = 0;
    let periodSumFull = 0;
    let trailingFull = 0;
    let periodSubHalf = 0;
    let periodSumHalf = 0;
    let trailingHalf = 0;
    let subHalf = 0;
    let periodSubSqrt = 0;
    let periodSumSqrt = 0;
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let lookbackFull = 0;
    let lookbackHalf = 0;
    let barsUntilAnchorFull = 0;
    let barsUntilAnchorHalf = 0;
    let barsUntilAnchorSqrt = 0;
    let tempReal2 = 0;
    let windowSub = 0;
    let windowSum = 0;
    let rw = 0;
    let dRing!: Float64Array;
    let dRing_Idx = 0;
    let maxIdx_dRing = 0;
    /* Double: an integer weight slows the Rust loop. */
    halfPeriod = ((optInTimePeriod / 2) | 0);
    sqrtPeriod = (Math.sqrt(optInTimePeriod) | 0);
    lookbackSqrt = wmaLookbackPositional(sqrtPeriod, core);
    lookbackTotal = wmaLookbackPositional(optInTimePeriod, core) + lookbackSqrt;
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
      return RetCode.INSUFFICIENT_HISTORY;
    }
    /* The two price WMAs are anchored where the first de-lagged value is
     * needed: lookbackSqrt bars before the first requested output.
     * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
     */
    wmaStartIdx = startIdx - lookbackSqrt;
    dividerFull = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
    /* Each WMA stage counts its first bar as due for a re-anchor, as TA_WMA
     * does: the window scan also primes the totals.
     */
    lookbackFull = optInTimePeriod - 1;
    periodSubFull = 0.0;
    periodSumFull = 0.0;
    trailingIdxFull = wmaStartIdx - lookbackFull;
    barsUntilAnchorFull = 1;
    trailingFull = 0.0;
    outIdx = 0;
    /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
     * param so the stream analyzer sees a param-pure dual-mode split.
     */
    /* General regime: optInTimePeriod >= 4, so halfPeriod >= 2 and
     * sqrtPeriod >= 2 -- no period-1 special cases below this point.
     */
    dividerHalf = halfPeriod * (halfPeriod + 1) / 2.0;
    dividerSqrt = sqrtPeriod * (sqrtPeriod + 1) / 2.0;
    lookbackHalf = halfPeriod - 1;
    periodSubHalf = 0.0;
    periodSumHalf = 0.0;
    trailingIdxHalf = wmaStartIdx - lookbackHalf;
    barsUntilAnchorHalf = 1;
    trailingHalf = 0.0;
    /* The de-lagged value computed at bar t leaves the outer WMA's window
     * sqrtPeriod bars later, so a single-cursor ring of sqrtPeriod slots
     * still holds it when it leaves: subtract the slot, overwrite it with
     * the current value, advance. The warm-up leaves the last slot unfilled;
     * the first bar re-anchors and never subtracts it.
     */
    ringSize = sqrtPeriod;
    if (ringSize < 1) {
      return RetCode.INTERNAL_ERROR;
    }
    dRing = new Float64Array(ringSize);
    maxIdx_dRing = ringSize - 1;
    dRing_Idx = 0;
    dRing[ringSize - 1] = 0.0;
    /* Warm-up: the sqrtPeriod-1 de-lagged values before the first output
     * fill the ring, which the outer WMA's first re-anchor then reads.
     */
    for (today = wmaStartIdx; today < startIdx; today += 1) {
      tempReal = inReal[today];
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        barsUntilAnchorFull = ((6 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumFull -= periodSubFull - tempReal * optInTimePeriod;
        periodSubFull += tempReal - trailingFull;
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      barsUntilAnchorHalf -= 1;
      if (barsUntilAnchorHalf <= 0) {
        barsUntilAnchorHalf = ((6 * halfPeriod) | 0);
        periodSubHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          periodSubHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumHalf -= periodSubHalf - tempReal * halfPeriod;
        periodSubHalf += tempReal - trailingHalf;
      }
      trailingHalf = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      halfOut = periodSumHalf / dividerHalf;
      diffReal = 2.0 * halfOut - fullOut;
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
    }
    periodSubSqrt = 0.0;
    periodSumSqrt = 0.0;
    barsUntilAnchorSqrt = 1;
    /* Read each departing bar when it is subtracted: a value carried across
     * bars costs a register, and Java at 16 XMM registers then spills a
     * running sum every bar. Keep the steady loop's half-period sum apart
     * from the warm-up's: shared, arm64 C# copies it between two registers
     * every bar.
     */
    trailingIdxFull -= 1;
    trailingIdxHalf -= 1;
    subHalf = periodSubHalf;
    /* Steady state: one pass, three rolling WMAs. Each bar's trailing read
     * sits sqrtPeriod-2 or more slots ahead of its store, zero at periods
     * 4..8, so keep that read before the store for outReal == inReal.
     */
    for (today = startIdx; today <= endIdx; today += 1) {
      tempReal = inReal[today];
      tempReal2 = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        barsUntilAnchorFull = ((6 * optInTimePeriod) | 0);
        /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
         * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
         */
        windowSub = 0.0;
        windowSum = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          windowSub += tempReal2;
          windowSum += tempReal2 * rw;
          rw += 1;
        }
        periodSubFull = windowSub;
        periodSumFull = windowSum;
      } else {
        /* Each stage steps its total itself and divides a copy: a C# stream
         * reloads a total it divides after this branch, and a stepped copy
         * lengthens the open loop's chain.
         */
        periodSumFull -= periodSubFull - tempReal * optInTimePeriod;
        windowSum = periodSumFull;
        periodSubFull += tempReal - tempReal2;
      }
      fullOut = windowSum / dividerFull;
      tempReal2 = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      barsUntilAnchorHalf -= 1;
      if (barsUntilAnchorHalf <= 0) {
        barsUntilAnchorHalf = ((6 * halfPeriod) | 0);
        windowSub = 0.0;
        windowSum = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          windowSub += tempReal2;
          windowSum += tempReal2 * rw;
          rw += 1;
        }
        subHalf = windowSub;
        periodSumHalf = windowSum;
      } else {
        periodSumHalf -= subHalf - tempReal * halfPeriod;
        windowSum = periodSumHalf;
        subHalf += tempReal - tempReal2;
      }
      halfOut = windowSum / dividerHalf;
      diffReal = 2.0 * halfOut - fullOut;
      /* The outer WMA consumes a DERIVED series that is never
       * materialised, so its rescan walks the de-lag ring: the slots after
       * dRing_Idx (which holds the departing value) and diffReal are the
       * whole window. Oldest first, weight counting up from 1 -- the
       * priming order above.
       */
      barsUntilAnchorSqrt -= 1;
      if (barsUntilAnchorSqrt <= 0) {
        barsUntilAnchorSqrt = ((6 * sqrtPeriod) | 0);
        windowSub = 0.0;
        windowSum = 0.0;
        rw = 1.0;
        ringWalk = dRing_Idx;
        for (q = 1; q < ringSize; q += 1) {
          ringWalk += 1;
          if (ringWalk >= ringSize) {
            ringWalk = 0;
          }
          tempReal2 = dRing[ringWalk];
          windowSub += tempReal2;
          windowSum += tempReal2 * rw;
          rw += 1;
        }
        windowSub += diffReal;
        windowSum += diffReal * sqrtPeriod;
        periodSubSqrt = windowSub;
        periodSumSqrt = windowSum;
      } else {
        periodSumSqrt -= periodSubSqrt - diffReal * sqrtPeriod;
        windowSum = periodSumSqrt;
        periodSubSqrt += diffReal - dRing[dRing_Idx];
      }
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
      outReal[((outIdx++ * outStride) | 0)] = windowSum / dividerSqrt;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    const cap_trailingIdxFull = today - trailingIdxFull;
    if (cap_trailingIdxFull < 1 || cap_trailingIdxFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdxFull = cap_trailingIdxFull > 0 ? cap_trailingIdxFull : 1;
    const capRing_trailingIdxFull_inReal = new Float64Array(allocN_trailingIdxFull);
    capRing_trailingIdxFull_inReal.set(inReal.subarray(historyLen - cap_trailingIdxFull, historyLen), 0);
    const cap_trailingIdxHalf = today - trailingIdxHalf;
    if (cap_trailingIdxHalf < 1 || cap_trailingIdxHalf > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdxHalf = cap_trailingIdxHalf > 0 ? cap_trailingIdxHalf : 1;
    const capRing_trailingIdxHalf_inReal = new Float64Array(allocN_trailingIdxHalf);
    capRing_trailingIdxHalf_inReal.set(inReal.subarray(historyLen - cap_trailingIdxHalf, historyLen), 0);
    const cap_jFull = lookbackFull + 1;
    if (cap_jFull < 1 || cap_jFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const capWin_jFull_inReal = inReal.slice(historyLen - cap_jFull, historyLen);
    const cap_jHalf = lookbackHalf + 1;
    if (cap_jHalf < 1 || cap_jHalf > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const capWin_jHalf_inReal = inReal.slice(historyLen - cap_jHalf, historyLen);
    const capCb_dRing = maxIdx_dRing + 1;
    if (capCb_dRing > historyLen + 1) {
      return RetCode.INTERNAL_ERROR;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.dividerFull = dividerFull;
    sp.periodSubFull = periodSubFull;
    sp.periodSumFull = periodSumFull;
    sp.trailingFull = trailingFull;
    sp.lookbackFull = lookbackFull;
    sp.barsUntilAnchorFull = barsUntilAnchorFull;
    sp.halfPeriod = halfPeriod;
    sp.sqrtPeriod = sqrtPeriod;
    sp.ringSize = ringSize;
    sp.dividerHalf = dividerHalf;
    sp.dividerSqrt = dividerSqrt;
    sp.periodSumHalf = periodSumHalf;
    sp.subHalf = subHalf;
    sp.periodSubSqrt = periodSubSqrt;
    sp.periodSumSqrt = periodSumSqrt;
    sp.lookbackHalf = lookbackHalf;
    sp.barsUntilAnchorHalf = barsUntilAnchorHalf;
    sp.barsUntilAnchorSqrt = barsUntilAnchorSqrt;
    sp.dRing_Idx = dRing_Idx;
    sp.maxIdx_dRing = maxIdx_dRing;
    sp.ringPos_trailingIdxFull = 0;
    sp.ringCap_trailingIdxFull = cap_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal = capRing_trailingIdxFull_inReal;
    sp.ringPos_trailingIdxHalf = 0;
    sp.ringCap_trailingIdxHalf = cap_trailingIdxHalf;
    sp.ring_trailingIdxHalf_inReal = capRing_trailingIdxHalf_inReal;
    sp.winPos_jFull = 0;
    sp.winCap_jFull = cap_jFull;
    sp.win_jFull_inReal = capWin_jFull_inReal;
    sp.winPos_jHalf = 0;
    sp.winCap_jHalf = cap_jHalf;
    sp.win_jHalf_inReal = capWin_jHalf_inReal;
    sp.cb_dRing = dRing;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function hmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): HmaStream {
  const sp = HmaStream.of(core);
  const retCode = hmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HMA openAndFill', inReal.length, startIdx, hmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && hmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('HMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('HMA openAndFill', retCode);
}

/** @internal */
export function hmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): HmaStream {
  const sp = HmaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = hmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HMA open', inReal.length, startIdx, hmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && hmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('HMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('HMA open', retCode);
}

/** @internal */
export function hmaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): HmaStream {
  optInTimePeriod = requireInt32('HMA open', 'timePeriod', optInTimePeriod);
  requireArgument('HMA open', 'real', inReal);
  requireHistory('HMA open', 'real', inReal.length);
  return hmaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function hmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): HmaStream {
  optInTimePeriod = requireInt32('HMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('HMA openAndFill', 'real', inReal);
  requireHistory('HMA openAndFill', 'real', inReal.length);
  const guardLookback = hmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('HMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('HMA openAndFill', inReal.length, guardLookback);
  requireOutput('HMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('HMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('HMA openAndFill', 'outReal', 'real');
  }
  return hmaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live HMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link hma} there.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `hmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { hmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = hmaOpen(series, { timePeriod: 20 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function hmaOpen(real: ArrayLike<number>, options?: HmaOptions): HmaStream {
  const o = hmaOptionsOf('HMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('HMA open', o.core);
  return hmaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link hmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link hma}.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link HmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link hma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `hmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { hmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = hmaOpenAndFill(series, { timePeriod: 20 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function hmaOpenAndFill(real: ArrayLike<number>, options?: HmaOptions): HmaResult & { stream: HmaStream } {
  const o = hmaOptionsOf('HMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('HMA openAndFill', o.core);
  const capacity = fillCapacity(hmaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = hmaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function hmaStepTape(sp: HmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let tempReal2 = 0;
    let rw = 0;
    tempReal = inReal;
    sp.barsUntilAnchorFull -= 1;
    if (sp.barsUntilAnchorFull <= 0) {
      sp.barsUntilAnchorFull = ((6 * sp.optInTimePeriod) | 0);
      sp.periodSubFull = 0.0;
      sp.periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = tape[(tapeBase - jFull) & tapeMask];
        sp.periodSubFull += tempReal2;
        sp.periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    } else {
      sp.periodSumFull -= sp.periodSubFull - tempReal * sp.optInTimePeriod;
      sp.periodSubFull += tempReal - sp.trailingFull;
    }
    sp.trailingFull = tape[(tapeBase - sp.ringCap_trailingIdxFull) & tapeMask];
    fullOut = sp.periodSumFull / sp.dividerFull;
    sp.cur_outReal = 2.0 * tempReal - fullOut;
  } else {
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let tempReal2 = 0;
    let windowSub = 0;
    let windowSum = 0;
    let rw = 0;
    tempReal = inReal;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxFull) & tapeMask];
    sp.barsUntilAnchorFull -= 1;
    if (sp.barsUntilAnchorFull <= 0) {
      sp.barsUntilAnchorFull = ((6 * sp.optInTimePeriod) | 0);
      /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
       * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
       */
      windowSub = 0.0;
      windowSum = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = tape[(tapeBase - jFull) & tapeMask];
        windowSub += tempReal2;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      sp.periodSubFull = windowSub;
      sp.periodSumFull = windowSum;
    } else {
      /* Each stage steps its total itself and divides a copy: a C# stream
       * reloads a total it divides after this branch, and a stepped copy
       * lengthens the open loop's chain.
       */
      sp.periodSumFull -= sp.periodSubFull - tempReal * sp.optInTimePeriod;
      windowSum = sp.periodSumFull;
      sp.periodSubFull += tempReal - tempReal2;
    }
    fullOut = windowSum / sp.dividerFull;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxHalf) & tapeMask];
    sp.barsUntilAnchorHalf -= 1;
    if (sp.barsUntilAnchorHalf <= 0) {
      sp.barsUntilAnchorHalf = ((6 * sp.halfPeriod) | 0);
      windowSub = 0.0;
      windowSum = 0.0;
      rw = 1.0;
      for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
        tempReal2 = tape[(tapeBase - jHalf) & tapeMask];
        windowSub += tempReal2;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      sp.subHalf = windowSub;
      sp.periodSumHalf = windowSum;
    } else {
      sp.periodSumHalf -= sp.subHalf - tempReal * sp.halfPeriod;
      windowSum = sp.periodSumHalf;
      sp.subHalf += tempReal - tempReal2;
    }
    halfOut = windowSum / sp.dividerHalf;
    diffReal = 2.0 * halfOut - fullOut;
    /* The outer WMA consumes a DERIVED series that is never
     * materialised, so its rescan walks the de-lag ring: the slots after
     * dRing_Idx (which holds the departing value) and diffReal are the
     * whole window. Oldest first, weight counting up from 1 -- the
     * priming order above.
     */
    sp.barsUntilAnchorSqrt -= 1;
    if (sp.barsUntilAnchorSqrt <= 0) {
      sp.barsUntilAnchorSqrt = ((6 * sp.sqrtPeriod) | 0);
      windowSub = 0.0;
      windowSum = 0.0;
      rw = 1.0;
      ringWalk = sp.dRing_Idx;
      for (q = 1; q < sp.ringSize; q += 1) {
        ringWalk += 1;
        if (ringWalk >= sp.ringSize) {
          ringWalk = 0;
        }
        tempReal2 = sp.cb_dRing[ringWalk];
        windowSub += tempReal2;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      windowSub += diffReal;
      windowSum += diffReal * sp.sqrtPeriod;
      sp.periodSubSqrt = windowSub;
      sp.periodSumSqrt = windowSum;
    } else {
      sp.periodSumSqrt -= sp.periodSubSqrt - diffReal * sp.sqrtPeriod;
      windowSum = sp.periodSumSqrt;
      sp.periodSubSqrt += diffReal - sp.cb_dRing[sp.dRing_Idx];
    }
    sp.cb_dRing[sp.dRing_Idx] = diffReal;
    sp.dRing_Idx = sp.dRing_Idx + 1;
    if (sp.dRing_Idx > sp.maxIdx_dRing) {
      sp.dRing_Idx = 0;
    }
    sp.cur_outReal = windowSum / sp.dividerSqrt;
  }
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function hmaPeekTape(sp: HmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let cur_outReal = 0;
  if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let tempReal2 = 0;
    let rw = 0;
    let barsUntilAnchorFull = sp.barsUntilAnchorFull;
    let periodSubFull = sp.periodSubFull;
    let periodSumFull = sp.periodSumFull;
    let trailingFull = sp.trailingFull;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = tapeBase & tapeMask;
    pkVal0 = inReal;
    tempReal = inReal;
    barsUntilAnchorFull -= 1;
    if (barsUntilAnchorFull <= 0) {
      periodSubFull = 0.0;
      periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = (((tapeBase - jFull) & tapeMask) !== pkSlot0) ? tape[(tapeBase - jFull) & tapeMask] : pkVal0;
        periodSubFull += tempReal2;
        periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    } else {
      periodSumFull -= periodSubFull - tempReal * sp.optInTimePeriod;
      periodSubFull += tempReal - trailingFull;
    }
    fullOut = periodSumFull / sp.dividerFull;
    cur_outReal = 2.0 * tempReal - fullOut;
  } else {
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let tempReal2 = 0;
    let windowSum = 0;
    let rw = 0;
    let barsUntilAnchorFull = sp.barsUntilAnchorFull;
    let barsUntilAnchorHalf = sp.barsUntilAnchorHalf;
    let barsUntilAnchorSqrt = sp.barsUntilAnchorSqrt;
    let dRing_Idx = sp.dRing_Idx;
    let periodSubFull = sp.periodSubFull;
    let periodSubSqrt = sp.periodSubSqrt;
    let periodSumFull = sp.periodSumFull;
    let periodSumHalf = sp.periodSumHalf;
    let periodSumSqrt = sp.periodSumSqrt;
    let subHalf = sp.subHalf;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = tapeBase & tapeMask;
    pkVal0 = inReal;
    tempReal = inReal;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxFull) & tapeMask];
    barsUntilAnchorFull -= 1;
    if (barsUntilAnchorFull <= 0) {
      /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
       * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
       */
      windowSum = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = (((tapeBase - jFull) & tapeMask) !== pkSlot0) ? tape[(tapeBase - jFull) & tapeMask] : pkVal0;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
    } else {
      /* Each stage steps its total itself and divides a copy: a C# stream
       * reloads a total it divides after this branch, and a stepped copy
       * lengthens the open loop's chain.
       */
      periodSumFull -= periodSubFull - tempReal * sp.optInTimePeriod;
      windowSum = periodSumFull;
      periodSubFull += tempReal - tempReal2;
    }
    fullOut = windowSum / sp.dividerFull;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxHalf) & tapeMask];
    barsUntilAnchorHalf -= 1;
    if (barsUntilAnchorHalf <= 0) {
      windowSum = 0.0;
      rw = 1.0;
      for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
        tempReal2 = (((tapeBase - jHalf) & tapeMask) !== pkSlot0) ? tape[(tapeBase - jHalf) & tapeMask] : pkVal0;
        windowSum += tempReal2 * rw;
        rw += 1;
      }
    } else {
      periodSumHalf -= subHalf - tempReal * sp.halfPeriod;
      windowSum = periodSumHalf;
      subHalf += tempReal - tempReal2;
    }
    halfOut = windowSum / sp.dividerHalf;
    diffReal = 2.0 * halfOut - fullOut;
    /* The outer WMA consumes a DERIVED series that is never
     * materialised, so its rescan walks the de-lag ring: the slots after
     * dRing_Idx (which holds the departing value) and diffReal are the
     * whole window. Oldest first, weight counting up from 1 -- the
     * priming order above.
     */
    barsUntilAnchorSqrt -= 1;
    if (barsUntilAnchorSqrt <= 0) {
      windowSum = 0.0;
      rw = 1.0;
      ringWalk = dRing_Idx;
      for (q = 1; q < sp.ringSize; q += 1) {
        ringWalk += 1;
        if (ringWalk >= sp.ringSize) {
          ringWalk = 0;
        }
        tempReal2 = sp.cb_dRing[ringWalk];
        windowSum += tempReal2 * rw;
        rw += 1;
      }
      windowSum += diffReal * sp.sqrtPeriod;
    } else {
      periodSumSqrt -= periodSubSqrt - diffReal * sp.sqrtPeriod;
      windowSum = periodSumSqrt;
      periodSubSqrt += diffReal - sp.cb_dRing[dRing_Idx];
    }
    cur_outReal = windowSum / sp.dividerSqrt;
  }
  return cur_outReal;
}

/** @internal */
export function hmaTapeDetach(sp: HmaStream): number {
  let reach = 0;
  sp.ring_trailingIdxFull_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdxFull > reach) {
    reach = sp.ringCap_trailingIdxFull;
  }
  sp.win_jFull_inReal = new Float64Array(0);
  if (sp.winCap_jFull - 1 > reach) {
    reach = sp.winCap_jFull - 1;
  }
  sp.ring_trailingIdxHalf_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdxHalf > reach) {
    reach = sp.ringCap_trailingIdxHalf;
  }
  sp.win_jHalf_inReal = new Float64Array(0);
  if (sp.winCap_jHalf - 1 > reach) {
    reach = sp.winCap_jHalf - 1;
  }
  return reach;
}
