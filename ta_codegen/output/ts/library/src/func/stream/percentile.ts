// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, percentileLookbackPositional, percentileOptionsOf } from '../shared/percentile.ts';
import type { PercentileOptions, PercentileResult } from '../shared/percentile.ts';
import type { percentile } from '../batch/percentile.ts';

/**** Streaming API *****/

/**
 * A live PERCENTILE stream: one value per closed bar, bit-identical to
 * {@link percentile} over the same series. Open it with {@link percentileOpen} or
 * {@link percentileOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/percentile](https://ta-lib.org/functions/percentile).
 */
export class PercentileStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInPercentile: number = 0;
  /** @internal */
  loV: number = 0;
  /** @internal */
  hiV: number = 0;
  /** @internal */
  last: number = 0;
  /** @internal */
  pendNew: number = 0;
  /** @internal */
  pendOld: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  rank: number = 0;
  /** @internal */
  hiRank: number = 0;
  /** @internal */
  loRank: number = 0;
  /** @internal */
  tail: number = 0;
  /** @internal */
  lim: number = 0;
  /** @internal */
  run: number = 0;
  /** @internal */
  dPrev: number = 0;
  /** @internal */
  trend: number = 0;
  /** @internal */
  layout: number = 0;
  /** @internal */
  head: number = 0;
  /** @internal */
  pendPos: number = 0;
  /** @internal */
  pendDel: number = 0;
  /** @internal */
  runLen: number = 0;
  /** @internal */
  saving: number = 0;
  /** @internal */
  ring_Idx: number = 0;
  /** @internal */
  maxIdx_ring: number = 0;
  /** @internal */
  sorted_Idx: number = 0;
  /** @internal */
  maxIdx_sorted: number = 0;
  /** @internal */
  cb_ring: Float64Array = new Float64Array(1);
  /** @internal */
  cb_sorted: Float64Array = new Float64Array(1);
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
  static of(core: Core): PercentileStream {
    return new PercentileStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link percentile} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('PERCENTILE advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source series to take the percentile of.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('PERCENTILE update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('PERCENTILE update', 'real');
    }
    percentileStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source series to take the percentile of.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('PERCENTILE peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let newValue = 0;
    let result = 0;
    let cur_outReal = 0;
    newValue = inReal;
    /* The full window is the retained values with newValue inserted after
     * its equals, so its rank-th value is newValue clamped to the retained
     * values of rank rank-1 (loV) and rank (hiV).
     */
    result = newValue;
    if (sp.rank <= sp.lookbackTotal) {
      result = (result < sp.hiV) ? result : sp.hiV;
    }
    if (sp.rank > 1) {
      result = (result < sp.loV) ? sp.loV : result;
    }
    cur_outReal = result;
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
  clone(): PercentileStream {
    const c = new PercentileStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInPercentile = this.optInPercentile;
    c.loV = this.loV;
    c.hiV = this.hiV;
    c.last = this.last;
    c.pendNew = this.pendNew;
    c.pendOld = this.pendOld;
    c.lookbackTotal = this.lookbackTotal;
    c.rank = this.rank;
    c.hiRank = this.hiRank;
    c.loRank = this.loRank;
    c.tail = this.tail;
    c.lim = this.lim;
    c.run = this.run;
    c.dPrev = this.dPrev;
    c.trend = this.trend;
    c.layout = this.layout;
    c.head = this.head;
    c.pendPos = this.pendPos;
    c.pendDel = this.pendDel;
    c.runLen = this.runLen;
    c.saving = this.saving;
    c.ring_Idx = this.ring_Idx;
    c.maxIdx_ring = this.maxIdx_ring;
    c.sorted_Idx = this.sorted_Idx;
    c.maxIdx_sorted = this.maxIdx_sorted;
    c.cb_ring = this.cb_ring.slice();
    c.cb_sorted = this.cb_sorted.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function percentileStepImpl(sp: PercentileStream, inReal: number): void {
  let newValue = 0;
  let oldValue = 0;
  let result = 0;
  let held = 0;
  let cur = 0;
  let nxt = 0;
  let nx2 = 0;
  let ins = 0;
  let in2 = 0;
  let res = 0;
  let prv = 0;
  let j = 0;
  let k = 0;
  let e = 0;
  let dnStep = 0;
  let same = 0;
  let jh = 0;
  let jl = 0;
  let gain = 0;
  let pp = 0;
  let hiSlot = 0;
  let loSlot = 0;
  let pos = 0;
  let del = 0;
  let dp = 0;
  let dq = 0;
  let len = 0;
  let half = 0;
  let o2 = 0;
  let o3 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let freeSlot = 0;
  let maxSlot = 0;
  let nextSlot = 0;
  let bp = 0;
  let bq = 0;
  let q1 = 0;
  let q2 = 0;
  let q3 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let sP = 0;
  let sQ = 0;
  let slot = 0;
  let cnt = 0;
  let dn = 0;
  let seg = 0;
  let room = 0;
  newValue = inReal;
  /* The full window is the retained values with newValue inserted after
   * its equals, so its rank-th value is newValue clamped to the retained
   * values of rank rank-1 (loV) and rank (hiV).
   */
  result = newValue;
  if (sp.rank <= sp.lookbackTotal) {
    result = (result < sp.hiV) ? result : sp.hiV;
  }
  if (sp.rank > 1) {
    result = (result < sp.loV) ? sp.loV : result;
  }
  sp.cur_outReal = result;
  sp.cb_ring[sp.ring_Idx] = newValue;
  sp.ring_Idx = sp.ring_Idx + 1;
  if (sp.ring_Idx > sp.maxIdx_ring) {
    sp.ring_Idx = 0;
  }
  oldValue = sp.cb_ring[sp.ring_Idx];
  if (sp.lookbackTotal < 32) {
    if (sp.lookbackTotal === 1) {
      sp.cb_sorted[0] = newValue;
      sp.hiV = newValue;
      sp.loV = newValue;
    } else {
      /* 0/1 arithmetic, not conditional assignments: gcc threads those
       * into a branch on newValue < last, a coin flip on random data.
       * run starts at -1 so the first step cannot count twice.
       */
      dnStep = +(newValue < sp.last);
      same = +(dnStep === sp.dPrev);
      sp.run = (((sp.run + 1) * same) | 0);
      sp.dPrev = dnStep;
      sp.last = newValue;
      if (sp.run >= sp.lim) {
        /* The ring is then the sorted order, from its oldest slot on
         * a rising run and from its newest on a falling one, which
         * must be strict: read newest first, equal values would come
         * out in reverse age order. sorted is left stale until the
         * run breaks.
         */
        sp.run = sp.lim;
        if (dnStep === 0) {
          sp.trend = 1;
          jh = sp.ring_Idx + sp.rank;
          if (jh >= sp.optInTimePeriod) {
            jh -= sp.optInTimePeriod;
          }
          jl = (jh === 0) ? sp.lookbackTotal : jh - 1;
        } else {
          sp.trend = 2;
          jh = sp.ring_Idx + (sp.optInTimePeriod - sp.rank);
          if (jh >= sp.optInTimePeriod) {
            jh -= sp.optInTimePeriod;
          }
          jl = (jh === sp.lookbackTotal) ? 0 : jh + 1;
        }
        if (sp.rank <= sp.lookbackTotal) {
          sp.hiV = sp.cb_ring[jh];
        }
        if (sp.rank > 1) {
          sp.loV = sp.cb_ring[jl];
        }
      } else {
        if (sp.trend !== 0) {
          if (sp.trend === 1) {
            j = sp.ring_Idx;
            k = 0;
            while (k < sp.lookbackTotal) {
              sp.cb_sorted[k] = sp.cb_ring[j];
              j = (j === sp.lookbackTotal) ? 0 : j + 1;
              k += 1;
            }
          } else {
            j = sp.ring_Idx + sp.lookbackTotal - 1;
            if (j >= sp.optInTimePeriod) {
              j -= sp.optInTimePeriod;
            }
            k = 0;
            while (k < sp.lookbackTotal) {
              sp.cb_sorted[k] = sp.cb_ring[j];
              j = (j === 0) ? sp.lookbackTotal : j - 1;
              k += 1;
            }
          }
          sp.trend = 0;
        }
        /* With D the retained values less oldValue, slot k becomes
         * max(D[k-1], min(newValue, D[k])). The spare slot stands in
         * for D past the end.
         */
        sp.cb_sorted[sp.lookbackTotal] = newValue;
        cur = sp.cb_sorted[0];
        prv = (newValue < cur) ? newValue : cur;
        k = 0;
        do {
          nxt = sp.cb_sorted[k + 1];
          nx2 = sp.cb_sorted[k + 2];
          ins = (cur < oldValue) ? cur : nxt;
          in2 = (nxt < oldValue) ? nxt : nx2;
          res = (newValue < ins) ? newValue : ins;
          sp.cb_sorted[k] = (prv > res) ? prv : res;
          res = (newValue < in2) ? newValue : in2;
          sp.cb_sorted[k + 1] = (ins > res) ? ins : res;
          prv = in2;
          cur = nx2;
          k += 2;
        } while (k < sp.tail);
        sp.cb_sorted[sp.tail] = (prv > newValue) ? prv : newValue;
        if (sp.rank <= sp.lookbackTotal) {
          sp.hiV = sp.cb_sorted[sp.hiRank];
        }
        if (sp.rank > 1) {
          sp.loV = sp.cb_sorted[sp.loRank];
        }
      }
    }
  } else {
    if (sp.layout !== 0) {
      if (sp.layout === 2) {
        if (sp.pendDel < sp.pendPos) {
          for (k = sp.pendDel; k < sp.pendPos - 1; k += 1) {
            sp.cb_sorted[k] = sp.cb_sorted[k + 1];
          }
          sp.cb_sorted[sp.pendPos - 1] = sp.pendNew;
        } else {
          for (k = sp.pendDel; k > sp.pendPos; k -= 1) {
            sp.cb_sorted[k] = sp.cb_sorted[k - 1];
          }
          sp.cb_sorted[sp.pendPos] = sp.pendNew;
        }
        sp.layout = 1;
      }
      freeSlot = (sp.head === 0) ? sp.lookbackTotal : sp.head - 1;
      maxSlot = (freeSlot === 0) ? sp.lookbackTotal : freeSlot - 1;
      nextSlot = (maxSlot === 0) ? sp.lookbackTotal : maxSlot - 1;
      /* A new value tied with the minimum belongs after it, so only a
       * strictly smaller one may take the front.
       */
      if (newValue >= sp.cb_sorted[maxSlot] && oldValue <= sp.cb_sorted[sp.head]) {
        sp.cb_sorted[freeSlot] = newValue;
        sp.head = (sp.head === sp.lookbackTotal) ? 0 : sp.head + 1;
      } else if (newValue < sp.cb_sorted[sp.head] && oldValue > sp.cb_sorted[nextSlot]) {
        sp.cb_sorted[freeSlot] = newValue;
        sp.head = freeSlot;
      } else if (sp.saving > 0 || sp.lookbackTotal >= 2048) {
        /* pos = retained values <= newValue, del = retained values <
         * oldValue, both searched from the free slot as rank -1.
         */
        bp = freeSlot;
        bq = bp;
        len = sp.optInTimePeriod;
        while (len > 2) {
          half = (((len + 3) / 4) | 0);
          o3 = len - half;
          o2 = half + half;
          q1 = (bp < sp.optInTimePeriod - half) ? bp + half : bp + half - sp.optInTimePeriod;
          q2 = (bp < sp.optInTimePeriod - o2) ? bp + o2 : bp + o2 - sp.optInTimePeriod;
          q3 = (bp < sp.optInTimePeriod - o3) ? bp + o3 : bp + o3 - sp.optInTimePeriod;
          p1 = (bq < sp.optInTimePeriod - half) ? bq + half : bq + half - sp.optInTimePeriod;
          p2 = (bq < sp.optInTimePeriod - o2) ? bq + o2 : bq + o2 - sp.optInTimePeriod;
          p3 = (bq < sp.optInTimePeriod - o3) ? bq + o3 : bq + o3 - sp.optInTimePeriod;
          bp = (sp.cb_sorted[q1] <= newValue) ? q1 : bp;
          bp = (sp.cb_sorted[q2] <= newValue) ? q2 : bp;
          bp = (sp.cb_sorted[q3] <= newValue) ? q3 : bp;
          bq = (sp.cb_sorted[p1] < oldValue) ? p1 : bq;
          bq = (sp.cb_sorted[p2] < oldValue) ? p2 : bq;
          bq = (sp.cb_sorted[p3] < oldValue) ? p3 : bq;
          len = half;
        }
        if (len > 1) {
          sP = (bp < sp.lookbackTotal) ? bp + 1 : 0;
          sQ = (bq < sp.lookbackTotal) ? bq + 1 : 0;
          bp = (sp.cb_sorted[sP] <= newValue) ? sP : bp;
          bq = (sp.cb_sorted[sQ] < oldValue) ? sQ : bq;
        }
        pos = (bp >= freeSlot) ? bp - freeSlot : bp + sp.optInTimePeriod - freeSlot;
        del = (bq >= freeSlot) ? bq - freeSlot : bq + sp.optInTimePeriod - freeSlot;
        gain = (del < pos) ? pos - 1 - del : del - pos;
        seg = sp.lookbackTotal + ((((sp.lookbackTotal / 4) | 0) * 3) | 0);
        sp.saving = (sp.saving + gain + gain > seg) ? sp.saving + gain + gain - seg : 0;
        sp.saving = (sp.saving < ((sp.lookbackTotal * 16) | 0)) ? sp.saving : ((sp.lookbackTotal * 16) | 0);
        /* The hole left by oldValue travels to newValue's place the
         * shorter way round; going through the free slot moves head
         * by one.
         */
        slot = sp.head + del;
        if (slot >= sp.optInTimePeriod) {
          slot -= sp.optInTimePeriod;
        }
        if (del < pos) {
          cnt = pos - 1 - del;
          dn = 1;
        } else {
          cnt = del - pos;
          dn = 0;
        }
        if (cnt + cnt > sp.lookbackTotal) {
          cnt = sp.lookbackTotal - cnt;
          dn = 1 - dn;
          if (dn === 1) {
            sp.head = freeSlot;
          } else {
            sp.head = (sp.head === sp.lookbackTotal) ? 0 : sp.head + 1;
          }
        }
        if (dn === 1) {
          room = sp.lookbackTotal - slot;
          if (cnt <= room) {
            e = slot + cnt;
            for (k = slot; k < e; k += 1) {
              sp.cb_sorted[k] = sp.cb_sorted[k + 1];
            }
            slot = e;
          } else {
            for (k = slot; k < sp.lookbackTotal; k += 1) {
              sp.cb_sorted[k] = sp.cb_sorted[k + 1];
            }
            sp.cb_sorted[sp.lookbackTotal] = sp.cb_sorted[0];
            e = cnt - room - 1;
            for (k = 0; k < e; k += 1) {
              sp.cb_sorted[k] = sp.cb_sorted[k + 1];
            }
            slot = e;
          }
        } else if (cnt <= slot) {
          e = slot - cnt;
          for (k = slot; k > e; k -= 1) {
            sp.cb_sorted[k] = sp.cb_sorted[k - 1];
          }
          slot = e;
        } else {
          for (k = slot; k > 0; k -= 1) {
            sp.cb_sorted[k] = sp.cb_sorted[k - 1];
          }
          sp.cb_sorted[0] = sp.cb_sorted[sp.lookbackTotal];
          e = sp.lookbackTotal - (cnt - slot - 1);
          for (k = sp.lookbackTotal; k > e; k -= 1) {
            sp.cb_sorted[k] = sp.cb_sorted[k - 1];
          }
          slot = e;
        }
        sp.cb_sorted[slot] = newValue;
      } else {
        /* Back to layout 0: rotate head to slot 0 by three
         * reversals, then carry an empty pending update.
         */
        if (sp.head !== 0) {
          k = 0;
          e = sp.head - 1;
          while (k < e) {
            held = sp.cb_sorted[k];
            sp.cb_sorted[k] = sp.cb_sorted[e];
            sp.cb_sorted[e] = held;
            k += 1;
            e -= 1;
          }
          k = sp.head;
          e = sp.lookbackTotal;
          while (k < e) {
            held = sp.cb_sorted[k];
            sp.cb_sorted[k] = sp.cb_sorted[e];
            sp.cb_sorted[e] = held;
            k += 1;
            e -= 1;
          }
          k = 0;
          e = sp.lookbackTotal;
          while (k < e) {
            held = sp.cb_sorted[k];
            sp.cb_sorted[k] = sp.cb_sorted[e];
            sp.cb_sorted[e] = held;
            k += 1;
            e -= 1;
          }
          sp.head = 0;
        }
        sp.pendNew = sp.cb_sorted[0];
        sp.pendOld = sp.pendNew;
        sp.pendDel = 0;
        sp.pendPos = 1;
        sp.cb_sorted[sp.lookbackTotal] = sp.pendNew;
        sp.layout = 0;
        sp.runLen = 0;
      }
    }
    if (sp.layout === 0) {
      /* Branchless four-way search of the lagging array, no wrap. */
      pos = 0;
      del = 0;
      len = sp.optInTimePeriod;
      while (len > 2) {
        half = (((len + 3) / 4) | 0);
        o3 = len - half;
        o2 = half + half;
        t1 = pos + half;
        t2 = pos + o2;
        t3 = pos + o3;
        u1 = del + half;
        u2 = del + o2;
        u3 = del + o3;
        pos = (sp.cb_sorted[t1 - 1] <= newValue) ? t1 : pos;
        pos = (sp.cb_sorted[t2 - 1] <= newValue) ? t2 : pos;
        pos = (sp.cb_sorted[t3 - 1] <= newValue) ? t3 : pos;
        del = (sp.cb_sorted[u1 - 1] < oldValue) ? u1 : del;
        del = (sp.cb_sorted[u2 - 1] < oldValue) ? u2 : del;
        del = (sp.cb_sorted[u3 - 1] < oldValue) ? u3 : del;
        len = half;
      }
      /* Increments, not selects: gcc turns the select into a jump. */
      if (len > 1) {
        pos += +(sp.cb_sorted[pos] <= newValue);
        del += +(sp.cb_sorted[del] < oldValue);
      }
      pos += +(sp.pendNew <= newValue);
      del += +(sp.pendNew < oldValue);
      dp = +(sp.pendOld <= newValue);
      dq = +(sp.pendOld < oldValue);
      /* Clamped although exact for finite input: a NaN makes the counts
       * disagree with the corrections, and they index the shift below.
       */
      pos = (pos > dp) ? pos - dp : 0;
      del = (del > dq) ? del - dq : 0;
      pos = (pos < sp.lookbackTotal) ? pos : sp.lookbackTotal;
      del = (del < sp.lookbackTotal) ? del : sp.lookbackTotal;
      if (sp.pendDel < sp.pendPos) {
        for (k = sp.pendDel; k < sp.pendPos - 1; k += 1) {
          sp.cb_sorted[k] = sp.cb_sorted[k + 1];
        }
        sp.cb_sorted[sp.pendPos - 1] = sp.pendNew;
      } else {
        for (k = sp.pendDel; k > sp.pendPos; k -= 1) {
          sp.cb_sorted[k] = sp.cb_sorted[k - 1];
        }
        sp.cb_sorted[sp.pendPos] = sp.pendNew;
      }
      sp.cb_sorted[sp.lookbackTotal] = newValue;
      sp.pendPos = pos;
      sp.pendDel = del;
      sp.pendNew = newValue;
      sp.pendOld = oldValue;
      /* Leave for the ring after four bars that each add a new extreme
       * as the opposite one departs, or, from 300 values, while the
       * shift the ring would save keeps exceeding 3/4 of the window.
       */
      sp.runLen = (pos === del + sp.lookbackTotal || del === pos + sp.lookbackTotal - 1) ? sp.runLen + 1 : 0;
      if (sp.lookbackTotal >= 300) {
        gain = (del < pos) ? pos - 1 - del : del - pos;
        seg = sp.lookbackTotal + ((((sp.lookbackTotal / 4) | 0) * 3) | 0);
        sp.saving = (sp.saving + gain + gain > seg) ? sp.saving + gain + gain - seg : 0;
      }
      if (sp.runLen >= 4 || sp.saving > ((sp.lookbackTotal * 8) | 0)) {
        sp.layout = 2;
      }
    }
    if (sp.layout !== 1) {
      pp = (sp.pendDel < sp.pendPos) ? sp.pendPos - 1 : sp.pendPos;
      hiSlot = (sp.hiRank > pp) ? sp.hiRank - 1 : sp.hiRank;
      hiSlot += +(hiSlot >= sp.pendDel);
      hiSlot = (sp.hiRank === pp) ? sp.lookbackTotal : hiSlot;
      loSlot = (sp.loRank > pp) ? sp.loRank - 1 : sp.loRank;
      loSlot += +(loSlot >= sp.pendDel);
      loSlot = (sp.loRank === pp) ? sp.lookbackTotal : loSlot;
    } else {
      hiSlot = sp.head + sp.hiRank;
      if (hiSlot >= sp.optInTimePeriod) {
        hiSlot -= sp.optInTimePeriod;
      }
      loSlot = (hiSlot === 0) ? sp.lookbackTotal : hiSlot - 1;
    }
    if (sp.rank <= sp.lookbackTotal) {
      sp.hiV = sp.cb_sorted[hiSlot];
    }
    if (sp.rank > 1) {
      sp.loV = sp.cb_sorted[loSlot];
    }
  }
}

function percentileOpenImpl(
  sp: PercentileStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentile: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let newValue = 0;
  let oldValue = 0;
  let result = 0;
  let loV = 0;
  let hiV = 0;
  let last = 0;
  let pendNew = 0;
  let pendOld = 0;
  let held = 0;
  let cur = 0;
  let nxt = 0;
  let nx2 = 0;
  let ins = 0;
  let in2 = 0;
  let res = 0;
  let prv = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let k = 0;
  let e = 0;
  let nbSorted = 0;
  let rank = 0;
  let hiRank = 0;
  let loRank = 0;
  let s = 0;
  let t = 0;
  let w = 0;
  let lo = 0;
  let mid = 0;
  let hi = 0;
  let a = 0;
  let b = 0;
  let tail = 0;
  let lim = 0;
  let run = 0;
  let dnStep = 0;
  let same = 0;
  let dPrev = 0;
  let trend = 0;
  let jh = 0;
  let jl = 0;
  let layout = 0;
  let head = 0;
  let pendPos = 0;
  let pendDel = 0;
  let runLen = 0;
  let saving = 0;
  let gain = 0;
  let pp = 0;
  let hiSlot = 0;
  let loSlot = 0;
  let pos = 0;
  let del = 0;
  let dp = 0;
  let dq = 0;
  let len = 0;
  let half = 0;
  let o2 = 0;
  let o3 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let freeSlot = 0;
  let maxSlot = 0;
  let nextSlot = 0;
  let bp = 0;
  let bq = 0;
  let q1 = 0;
  let q2 = 0;
  let q3 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let sP = 0;
  let sQ = 0;
  let slot = 0;
  let cnt = 0;
  let dn = 0;
  let seg = 0;
  let room = 0;
  let ring!: Float64Array;
  let ring_Idx = 0;
  let maxIdx_ring = 0;
  let sorted!: Float64Array;
  let sorted_Idx = 0;
  let maxIdx_sorted = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 100;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentile === Core.REAL_DEFAULT) {
    optInPercentile = 50.0;
  } else if (!(optInPercentile >= 0e0 && optInPercentile <= 1e2)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The window is carried twice: "ring" by age, "sorted" by value. */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ring = new Float64Array(optInTimePeriod);
  maxIdx_ring = optInTimePeriod - 1;
  ring_Idx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sorted = new Float64Array(optInTimePeriod);
  maxIdx_sorted = optInTimePeriod - 1;
  sorted_Idx = 0;
  /* Never read as a value, but from 2048 values it is the first free slot and
   * travels with the ring: set so two handles over the same bars hold the same
   * state.
   */
  sorted[lookbackTotal] = 0.0;
  /* Keep the multiply left of the divide. (P*n)/100 reproduces exact integer
   * arithmetic; P/100 is inexact in binary64 and lands the product just above
   * an integer, one order statistic too high, at exactly the round
   * percentages a caller types.
   */
  rank = (Math.ceil(optInPercentile * optInTimePeriod / 100.0) | 0);
  if (rank < 1) {
    rank = 1;
  }
  if (rank > optInTimePeriod) {
    rank = optInTimePeriod;
  }
  hiRank = rank - 1;
  loRank = (hiRank > 0) ? hiRank - 1 : 0;
  /* The retained values are sorted ascending with every run of equal values
   * in age order: the departing value is then the first of its run bit for
   * bit, and a new value goes after its equals. Only the sign of a zero can
   * observe that order, and it does.
   */
  i = startIdx - lookbackTotal;
  if (lookbackTotal < 100) {
    nbSorted = 0;
    while (i < startIdx) {
      newValue = inReal[i];
      j = nbSorted;
      while (j > 0 && sorted[j - 1] > newValue) {
        sorted[j] = sorted[j - 1];
        j -= 1;
      }
      sorted[j] = newValue;
      nbSorted += 1;
      ring[ring_Idx] = newValue;
      i += 1;
      ring_Idx++;
      if (ring_Idx > maxIdx_ring) {
        ring_Idx = 0;
      }
    }
  } else {
    /* Bottom-up merge sort, stable, with ring as the other half until it
     * is filled by age below.
     */
    sorted[0] = inReal[i];
    j = 1;
    while (j < lookbackTotal && inReal[i + j - 1] <= inReal[i + j]) {
      sorted[j] = inReal[i + j];
      j += 1;
    }
    if (j < lookbackTotal) {
      s = 0;
      while (s < lookbackTotal) {
        e = s + 16;
        if (e > lookbackTotal) {
          e = lookbackTotal;
        }
        t = s;
        while (t < e) {
          newValue = inReal[i + t];
          j = t;
          while (j > s && sorted[j - 1] > newValue) {
            sorted[j] = sorted[j - 1];
            j -= 1;
          }
          sorted[j] = newValue;
          t += 1;
        }
        s = e;
      }
      w = 16;
      while (w < lookbackTotal) {
        lo = 0;
        while (lo < lookbackTotal) {
          mid = lo + w;
          if (mid > lookbackTotal) {
            mid = lookbackTotal;
          }
          hi = mid + w;
          if (hi > lookbackTotal) {
            hi = lookbackTotal;
          }
          a = lo;
          b = mid;
          t = lo;
          if (mid < hi && sorted[mid - 1] > sorted[mid]) {
            while (a < mid && b < hi) {
              if (sorted[b] < sorted[a]) {
                ring[t] = sorted[b];
                b += 1;
              } else {
                ring[t] = sorted[a];
                a += 1;
              }
              t += 1;
            }
          }
          while (a < mid) {
            ring[t] = sorted[a];
            a += 1;
            t += 1;
          }
          while (b < hi) {
            ring[t] = sorted[b];
            b += 1;
            t += 1;
          }
          lo = hi;
        }
        w += w;
        if (w < lookbackTotal) {
          lo = 0;
          while (lo < lookbackTotal) {
            mid = lo + w;
            if (mid > lookbackTotal) {
              mid = lookbackTotal;
            }
            hi = mid + w;
            if (hi > lookbackTotal) {
              hi = lookbackTotal;
            }
            a = lo;
            b = mid;
            t = lo;
            if (mid < hi && ring[mid - 1] > ring[mid]) {
              while (a < mid && b < hi) {
                if (ring[b] < ring[a]) {
                  sorted[t] = ring[b];
                  b += 1;
                } else {
                  sorted[t] = ring[a];
                  a += 1;
                }
                t += 1;
              }
            }
            while (a < mid) {
              sorted[t] = ring[a];
              a += 1;
              t += 1;
            }
            while (b < hi) {
              sorted[t] = ring[b];
              b += 1;
              t += 1;
            }
            lo = hi;
          }
          w += w;
        } else {
          t = 0;
          while (t < lookbackTotal) {
            sorted[t] = ring[t];
            t += 1;
          }
        }
      }
    }
    t = 0;
    while (t < lookbackTotal) {
      ring[t] = inReal[i + t];
      t += 1;
    }
    ring_Idx = lookbackTotal;
    i = startIdx;
  }
  /* Below 32 values: every bar rewrites the whole window with no
   * data-dependent branch, or, after a long enough run in one direction,
   * reads the two ranks it needs straight off the ring.
   */
  tail = lookbackTotal - ((lookbackTotal % 2) | 0);
  lim = (lookbackTotal > 13) ? lookbackTotal - 2 : 11;
  run = -1;
  dPrev = 0;
  trend = 0;
  last = inReal[startIdx - 1];
  /* From m = 32 retained values, layout 0 keeps slots 0..m-1 ONE BAR BEHIND:
   * the previous bar's update (remove rank pendDel, insert pendNew at pendPos
   * counted before the removal) is still pending and the spare slot m holds
   * pendNew. A bar searches that array and corrects its counts by two
   * compares, so its search does not wait on the previous bar's shift.
   * Layout 1 is a ring of all m+1 slots, rank r at slot head+r and the free
   * slot just before head; layout 2 is layout 1 with the pending update still
   * to apply. The ring pays for itself on a trending window, where a new
   * extreme arrives as the opposite one departs, and from 2048 values, where
   * moving the shorter way round halves the shift.
   */
  layout = +(lookbackTotal >= 2048);
  head = 0;
  runLen = 0;
  saving = 0;
  pendNew = sorted[0];
  pendOld = pendNew;
  pendDel = 0;
  pendPos = 1;
  hiV = (rank <= lookbackTotal) ? sorted[hiRank] : 0.0;
  loV = (rank > 1) ? sorted[loRank] : 0.0;
  /* Both scratch buffers hold copies and inReal is never read below i, so
   * inReal and outReal may be the same buffer.
   *
   * Every store to state sits BELOW the output store: the streaming peek
   * frame is this loop cut there.
   */
  outIdx = 0;
  do {
    newValue = inReal[i];
    /* The full window is the retained values with newValue inserted after
     * its equals, so its rank-th value is newValue clamped to the retained
     * values of rank rank-1 (loV) and rank (hiV).
     */
    result = newValue;
    if (rank <= lookbackTotal) {
      result = (result < hiV) ? result : hiV;
    }
    if (rank > 1) {
      result = (result < loV) ? loV : result;
    }
    outReal[((outIdx * outStride) | 0)] = result;
    outIdx += 1;
    ring[ring_Idx] = newValue;
    ring_Idx++;
    if (ring_Idx > maxIdx_ring) {
      ring_Idx = 0;
    }
    oldValue = ring[ring_Idx];
    if (lookbackTotal < 32) {
      if (lookbackTotal === 1) {
        sorted[0] = newValue;
        hiV = newValue;
        loV = newValue;
      } else {
        /* 0/1 arithmetic, not conditional assignments: gcc threads those
         * into a branch on newValue < last, a coin flip on random data.
         * run starts at -1 so the first step cannot count twice.
         */
        dnStep = +(newValue < last);
        same = +(dnStep === dPrev);
        run = (((run + 1) * same) | 0);
        dPrev = dnStep;
        last = newValue;
        if (run >= lim) {
          /* The ring is then the sorted order, from its oldest slot on
           * a rising run and from its newest on a falling one, which
           * must be strict: read newest first, equal values would come
           * out in reverse age order. sorted is left stale until the
           * run breaks.
           */
          run = lim;
          if (dnStep === 0) {
            trend = 1;
            jh = ring_Idx + rank;
            if (jh >= optInTimePeriod) {
              jh -= optInTimePeriod;
            }
            jl = (jh === 0) ? lookbackTotal : jh - 1;
          } else {
            trend = 2;
            jh = ring_Idx + (optInTimePeriod - rank);
            if (jh >= optInTimePeriod) {
              jh -= optInTimePeriod;
            }
            jl = (jh === lookbackTotal) ? 0 : jh + 1;
          }
          if (rank <= lookbackTotal) {
            hiV = ring[jh];
          }
          if (rank > 1) {
            loV = ring[jl];
          }
        } else {
          if (trend !== 0) {
            if (trend === 1) {
              j = ring_Idx;
              k = 0;
              while (k < lookbackTotal) {
                sorted[k] = ring[j];
                j = (j === lookbackTotal) ? 0 : j + 1;
                k += 1;
              }
            } else {
              j = ring_Idx + lookbackTotal - 1;
              if (j >= optInTimePeriod) {
                j -= optInTimePeriod;
              }
              k = 0;
              while (k < lookbackTotal) {
                sorted[k] = ring[j];
                j = (j === 0) ? lookbackTotal : j - 1;
                k += 1;
              }
            }
            trend = 0;
          }
          /* With D the retained values less oldValue, slot k becomes
           * max(D[k-1], min(newValue, D[k])). The spare slot stands in
           * for D past the end.
           */
          sorted[lookbackTotal] = newValue;
          cur = sorted[0];
          prv = (newValue < cur) ? newValue : cur;
          k = 0;
          do {
            nxt = sorted[k + 1];
            nx2 = sorted[k + 2];
            ins = (cur < oldValue) ? cur : nxt;
            in2 = (nxt < oldValue) ? nxt : nx2;
            res = (newValue < ins) ? newValue : ins;
            sorted[k] = (prv > res) ? prv : res;
            res = (newValue < in2) ? newValue : in2;
            sorted[k + 1] = (ins > res) ? ins : res;
            prv = in2;
            cur = nx2;
            k += 2;
          } while (k < tail);
          sorted[tail] = (prv > newValue) ? prv : newValue;
          if (rank <= lookbackTotal) {
            hiV = sorted[hiRank];
          }
          if (rank > 1) {
            loV = sorted[loRank];
          }
        }
      }
    } else {
      if (layout !== 0) {
        if (layout === 2) {
          if (pendDel < pendPos) {
            for (k = pendDel; k < pendPos - 1; k += 1) {
              sorted[k] = sorted[k + 1];
            }
            sorted[pendPos - 1] = pendNew;
          } else {
            for (k = pendDel; k > pendPos; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            sorted[pendPos] = pendNew;
          }
          layout = 1;
        }
        freeSlot = (head === 0) ? lookbackTotal : head - 1;
        maxSlot = (freeSlot === 0) ? lookbackTotal : freeSlot - 1;
        nextSlot = (maxSlot === 0) ? lookbackTotal : maxSlot - 1;
        /* A new value tied with the minimum belongs after it, so only a
         * strictly smaller one may take the front.
         */
        if (newValue >= sorted[maxSlot] && oldValue <= sorted[head]) {
          sorted[freeSlot] = newValue;
          head = (head === lookbackTotal) ? 0 : head + 1;
        } else if (newValue < sorted[head] && oldValue > sorted[nextSlot]) {
          sorted[freeSlot] = newValue;
          head = freeSlot;
        } else if (saving > 0 || lookbackTotal >= 2048) {
          /* pos = retained values <= newValue, del = retained values <
           * oldValue, both searched from the free slot as rank -1.
           */
          bp = freeSlot;
          bq = bp;
          len = optInTimePeriod;
          while (len > 2) {
            half = (((len + 3) / 4) | 0);
            o3 = len - half;
            o2 = half + half;
            q1 = (bp < optInTimePeriod - half) ? bp + half : bp + half - optInTimePeriod;
            q2 = (bp < optInTimePeriod - o2) ? bp + o2 : bp + o2 - optInTimePeriod;
            q3 = (bp < optInTimePeriod - o3) ? bp + o3 : bp + o3 - optInTimePeriod;
            p1 = (bq < optInTimePeriod - half) ? bq + half : bq + half - optInTimePeriod;
            p2 = (bq < optInTimePeriod - o2) ? bq + o2 : bq + o2 - optInTimePeriod;
            p3 = (bq < optInTimePeriod - o3) ? bq + o3 : bq + o3 - optInTimePeriod;
            bp = (sorted[q1] <= newValue) ? q1 : bp;
            bp = (sorted[q2] <= newValue) ? q2 : bp;
            bp = (sorted[q3] <= newValue) ? q3 : bp;
            bq = (sorted[p1] < oldValue) ? p1 : bq;
            bq = (sorted[p2] < oldValue) ? p2 : bq;
            bq = (sorted[p3] < oldValue) ? p3 : bq;
            len = half;
          }
          if (len > 1) {
            sP = (bp < lookbackTotal) ? bp + 1 : 0;
            sQ = (bq < lookbackTotal) ? bq + 1 : 0;
            bp = (sorted[sP] <= newValue) ? sP : bp;
            bq = (sorted[sQ] < oldValue) ? sQ : bq;
          }
          pos = (bp >= freeSlot) ? bp - freeSlot : bp + optInTimePeriod - freeSlot;
          del = (bq >= freeSlot) ? bq - freeSlot : bq + optInTimePeriod - freeSlot;
          gain = (del < pos) ? pos - 1 - del : del - pos;
          seg = lookbackTotal + ((((lookbackTotal / 4) | 0) * 3) | 0);
          saving = (saving + gain + gain > seg) ? saving + gain + gain - seg : 0;
          saving = (saving < ((lookbackTotal * 16) | 0)) ? saving : ((lookbackTotal * 16) | 0);
          /* The hole left by oldValue travels to newValue's place the
           * shorter way round; going through the free slot moves head
           * by one.
           */
          slot = head + del;
          if (slot >= optInTimePeriod) {
            slot -= optInTimePeriod;
          }
          if (del < pos) {
            cnt = pos - 1 - del;
            dn = 1;
          } else {
            cnt = del - pos;
            dn = 0;
          }
          if (cnt + cnt > lookbackTotal) {
            cnt = lookbackTotal - cnt;
            dn = 1 - dn;
            if (dn === 1) {
              head = freeSlot;
            } else {
              head = (head === lookbackTotal) ? 0 : head + 1;
            }
          }
          if (dn === 1) {
            room = lookbackTotal - slot;
            if (cnt <= room) {
              e = slot + cnt;
              for (k = slot; k < e; k += 1) {
                sorted[k] = sorted[k + 1];
              }
              slot = e;
            } else {
              for (k = slot; k < lookbackTotal; k += 1) {
                sorted[k] = sorted[k + 1];
              }
              sorted[lookbackTotal] = sorted[0];
              e = cnt - room - 1;
              for (k = 0; k < e; k += 1) {
                sorted[k] = sorted[k + 1];
              }
              slot = e;
            }
          } else if (cnt <= slot) {
            e = slot - cnt;
            for (k = slot; k > e; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            slot = e;
          } else {
            for (k = slot; k > 0; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            sorted[0] = sorted[lookbackTotal];
            e = lookbackTotal - (cnt - slot - 1);
            for (k = lookbackTotal; k > e; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            slot = e;
          }
          sorted[slot] = newValue;
        } else {
          /* Back to layout 0: rotate head to slot 0 by three
           * reversals, then carry an empty pending update.
           */
          if (head !== 0) {
            k = 0;
            e = head - 1;
            while (k < e) {
              held = sorted[k];
              sorted[k] = sorted[e];
              sorted[e] = held;
              k += 1;
              e -= 1;
            }
            k = head;
            e = lookbackTotal;
            while (k < e) {
              held = sorted[k];
              sorted[k] = sorted[e];
              sorted[e] = held;
              k += 1;
              e -= 1;
            }
            k = 0;
            e = lookbackTotal;
            while (k < e) {
              held = sorted[k];
              sorted[k] = sorted[e];
              sorted[e] = held;
              k += 1;
              e -= 1;
            }
            head = 0;
          }
          pendNew = sorted[0];
          pendOld = pendNew;
          pendDel = 0;
          pendPos = 1;
          sorted[lookbackTotal] = pendNew;
          layout = 0;
          runLen = 0;
        }
      }
      if (layout === 0) {
        /* Branchless four-way search of the lagging array, no wrap. */
        pos = 0;
        del = 0;
        len = optInTimePeriod;
        while (len > 2) {
          half = (((len + 3) / 4) | 0);
          o3 = len - half;
          o2 = half + half;
          t1 = pos + half;
          t2 = pos + o2;
          t3 = pos + o3;
          u1 = del + half;
          u2 = del + o2;
          u3 = del + o3;
          pos = (sorted[t1 - 1] <= newValue) ? t1 : pos;
          pos = (sorted[t2 - 1] <= newValue) ? t2 : pos;
          pos = (sorted[t3 - 1] <= newValue) ? t3 : pos;
          del = (sorted[u1 - 1] < oldValue) ? u1 : del;
          del = (sorted[u2 - 1] < oldValue) ? u2 : del;
          del = (sorted[u3 - 1] < oldValue) ? u3 : del;
          len = half;
        }
        /* Increments, not selects: gcc turns the select into a jump. */
        if (len > 1) {
          pos += +(sorted[pos] <= newValue);
          del += +(sorted[del] < oldValue);
        }
        pos += +(pendNew <= newValue);
        del += +(pendNew < oldValue);
        dp = +(pendOld <= newValue);
        dq = +(pendOld < oldValue);
        /* Clamped although exact for finite input: a NaN makes the counts
         * disagree with the corrections, and they index the shift below.
         */
        pos = (pos > dp) ? pos - dp : 0;
        del = (del > dq) ? del - dq : 0;
        pos = (pos < lookbackTotal) ? pos : lookbackTotal;
        del = (del < lookbackTotal) ? del : lookbackTotal;
        if (pendDel < pendPos) {
          for (k = pendDel; k < pendPos - 1; k += 1) {
            sorted[k] = sorted[k + 1];
          }
          sorted[pendPos - 1] = pendNew;
        } else {
          for (k = pendDel; k > pendPos; k -= 1) {
            sorted[k] = sorted[k - 1];
          }
          sorted[pendPos] = pendNew;
        }
        sorted[lookbackTotal] = newValue;
        pendPos = pos;
        pendDel = del;
        pendNew = newValue;
        pendOld = oldValue;
        /* Leave for the ring after four bars that each add a new extreme
         * as the opposite one departs, or, from 300 values, while the
         * shift the ring would save keeps exceeding 3/4 of the window.
         */
        runLen = (pos === del + lookbackTotal || del === pos + lookbackTotal - 1) ? runLen + 1 : 0;
        if (lookbackTotal >= 300) {
          gain = (del < pos) ? pos - 1 - del : del - pos;
          seg = lookbackTotal + ((((lookbackTotal / 4) | 0) * 3) | 0);
          saving = (saving + gain + gain > seg) ? saving + gain + gain - seg : 0;
        }
        if (runLen >= 4 || saving > ((lookbackTotal * 8) | 0)) {
          layout = 2;
        }
      }
      if (layout !== 1) {
        pp = (pendDel < pendPos) ? pendPos - 1 : pendPos;
        hiSlot = (hiRank > pp) ? hiRank - 1 : hiRank;
        hiSlot += +(hiSlot >= pendDel);
        hiSlot = (hiRank === pp) ? lookbackTotal : hiSlot;
        loSlot = (loRank > pp) ? loRank - 1 : loRank;
        loSlot += +(loSlot >= pendDel);
        loSlot = (loRank === pp) ? lookbackTotal : loSlot;
      } else {
        hiSlot = head + hiRank;
        if (hiSlot >= optInTimePeriod) {
          hiSlot -= optInTimePeriod;
        }
        loSlot = (hiSlot === 0) ? lookbackTotal : hiSlot - 1;
      }
      if (rank <= lookbackTotal) {
        hiV = sorted[hiSlot];
      }
      if (rank > 1) {
        loV = sorted[loSlot];
      }
    }
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_ring = maxIdx_ring + 1;
  if (capCb_ring > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_sorted = maxIdx_sorted + 1;
  if (capCb_sorted > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInPercentile = optInPercentile;
  sp.loV = loV;
  sp.hiV = hiV;
  sp.last = last;
  sp.pendNew = pendNew;
  sp.pendOld = pendOld;
  sp.lookbackTotal = lookbackTotal;
  sp.rank = rank;
  sp.hiRank = hiRank;
  sp.loRank = loRank;
  sp.tail = tail;
  sp.lim = lim;
  sp.run = run;
  sp.dPrev = dPrev;
  sp.trend = trend;
  sp.layout = layout;
  sp.head = head;
  sp.pendPos = pendPos;
  sp.pendDel = pendDel;
  sp.runLen = runLen;
  sp.saving = saving;
  sp.ring_Idx = ring_Idx;
  sp.maxIdx_ring = maxIdx_ring;
  sp.sorted_Idx = sorted_Idx;
  sp.maxIdx_sorted = maxIdx_sorted;
  sp.cb_ring = ring;
  sp.cb_sorted = sorted;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function percentileOpenSinkFrame(
  sp: PercentileStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentile: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let newValue = 0;
  let oldValue = 0;
  let result = 0;
  let loV = 0;
  let hiV = 0;
  let last = 0;
  let pendNew = 0;
  let pendOld = 0;
  let held = 0;
  let cur = 0;
  let nxt = 0;
  let nx2 = 0;
  let ins = 0;
  let in2 = 0;
  let res = 0;
  let prv = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let k = 0;
  let e = 0;
  let nbSorted = 0;
  let rank = 0;
  let hiRank = 0;
  let loRank = 0;
  let s = 0;
  let t = 0;
  let w = 0;
  let lo = 0;
  let mid = 0;
  let hi = 0;
  let a = 0;
  let b = 0;
  let tail = 0;
  let lim = 0;
  let run = 0;
  let dnStep = 0;
  let same = 0;
  let dPrev = 0;
  let trend = 0;
  let jh = 0;
  let jl = 0;
  let layout = 0;
  let head = 0;
  let pendPos = 0;
  let pendDel = 0;
  let runLen = 0;
  let saving = 0;
  let gain = 0;
  let pp = 0;
  let hiSlot = 0;
  let loSlot = 0;
  let pos = 0;
  let del = 0;
  let dp = 0;
  let dq = 0;
  let len = 0;
  let half = 0;
  let o2 = 0;
  let o3 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let freeSlot = 0;
  let maxSlot = 0;
  let nextSlot = 0;
  let bp = 0;
  let bq = 0;
  let q1 = 0;
  let q2 = 0;
  let q3 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let sP = 0;
  let sQ = 0;
  let slot = 0;
  let cnt = 0;
  let dn = 0;
  let seg = 0;
  let room = 0;
  let ring!: Float64Array;
  let ring_Idx = 0;
  let maxIdx_ring = 0;
  let sorted!: Float64Array;
  let sorted_Idx = 0;
  let maxIdx_sorted = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 100;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentile === Core.REAL_DEFAULT) {
    optInPercentile = 50.0;
  } else if (!(optInPercentile >= 0e0 && optInPercentile <= 1e2)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The window is carried twice: "ring" by age, "sorted" by value. */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ring = new Float64Array(optInTimePeriod);
  maxIdx_ring = optInTimePeriod - 1;
  ring_Idx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sorted = new Float64Array(optInTimePeriod);
  maxIdx_sorted = optInTimePeriod - 1;
  sorted_Idx = 0;
  /* Never read as a value, but from 2048 values it is the first free slot and
   * travels with the ring: set so two handles over the same bars hold the same
   * state.
   */
  sorted[lookbackTotal] = 0.0;
  /* Keep the multiply left of the divide. (P*n)/100 reproduces exact integer
   * arithmetic; P/100 is inexact in binary64 and lands the product just above
   * an integer, one order statistic too high, at exactly the round
   * percentages a caller types.
   */
  rank = (Math.ceil(optInPercentile * optInTimePeriod / 100.0) | 0);
  if (rank < 1) {
    rank = 1;
  }
  if (rank > optInTimePeriod) {
    rank = optInTimePeriod;
  }
  hiRank = rank - 1;
  loRank = (hiRank > 0) ? hiRank - 1 : 0;
  /* The retained values are sorted ascending with every run of equal values
   * in age order: the departing value is then the first of its run bit for
   * bit, and a new value goes after its equals. Only the sign of a zero can
   * observe that order, and it does.
   */
  i = startIdx - lookbackTotal;
  if (lookbackTotal < 100) {
    nbSorted = 0;
    while (i < startIdx) {
      newValue = inReal[i];
      j = nbSorted;
      while (j > 0 && sorted[j - 1] > newValue) {
        sorted[j] = sorted[j - 1];
        j -= 1;
      }
      sorted[j] = newValue;
      nbSorted += 1;
      ring[ring_Idx] = newValue;
      i += 1;
      ring_Idx++;
      if (ring_Idx > maxIdx_ring) {
        ring_Idx = 0;
      }
    }
  } else {
    /* Bottom-up merge sort, stable, with ring as the other half until it
     * is filled by age below.
     */
    sorted[0] = inReal[i];
    j = 1;
    while (j < lookbackTotal && inReal[i + j - 1] <= inReal[i + j]) {
      sorted[j] = inReal[i + j];
      j += 1;
    }
    if (j < lookbackTotal) {
      s = 0;
      while (s < lookbackTotal) {
        e = s + 16;
        if (e > lookbackTotal) {
          e = lookbackTotal;
        }
        t = s;
        while (t < e) {
          newValue = inReal[i + t];
          j = t;
          while (j > s && sorted[j - 1] > newValue) {
            sorted[j] = sorted[j - 1];
            j -= 1;
          }
          sorted[j] = newValue;
          t += 1;
        }
        s = e;
      }
      w = 16;
      while (w < lookbackTotal) {
        lo = 0;
        while (lo < lookbackTotal) {
          mid = lo + w;
          if (mid > lookbackTotal) {
            mid = lookbackTotal;
          }
          hi = mid + w;
          if (hi > lookbackTotal) {
            hi = lookbackTotal;
          }
          a = lo;
          b = mid;
          t = lo;
          if (mid < hi && sorted[mid - 1] > sorted[mid]) {
            while (a < mid && b < hi) {
              if (sorted[b] < sorted[a]) {
                ring[t] = sorted[b];
                b += 1;
              } else {
                ring[t] = sorted[a];
                a += 1;
              }
              t += 1;
            }
          }
          while (a < mid) {
            ring[t] = sorted[a];
            a += 1;
            t += 1;
          }
          while (b < hi) {
            ring[t] = sorted[b];
            b += 1;
            t += 1;
          }
          lo = hi;
        }
        w += w;
        if (w < lookbackTotal) {
          lo = 0;
          while (lo < lookbackTotal) {
            mid = lo + w;
            if (mid > lookbackTotal) {
              mid = lookbackTotal;
            }
            hi = mid + w;
            if (hi > lookbackTotal) {
              hi = lookbackTotal;
            }
            a = lo;
            b = mid;
            t = lo;
            if (mid < hi && ring[mid - 1] > ring[mid]) {
              while (a < mid && b < hi) {
                if (ring[b] < ring[a]) {
                  sorted[t] = ring[b];
                  b += 1;
                } else {
                  sorted[t] = ring[a];
                  a += 1;
                }
                t += 1;
              }
            }
            while (a < mid) {
              sorted[t] = ring[a];
              a += 1;
              t += 1;
            }
            while (b < hi) {
              sorted[t] = ring[b];
              b += 1;
              t += 1;
            }
            lo = hi;
          }
          w += w;
        } else {
          t = 0;
          while (t < lookbackTotal) {
            sorted[t] = ring[t];
            t += 1;
          }
        }
      }
    }
    t = 0;
    while (t < lookbackTotal) {
      ring[t] = inReal[i + t];
      t += 1;
    }
    ring_Idx = lookbackTotal;
    i = startIdx;
  }
  /* Below 32 values: every bar rewrites the whole window with no
   * data-dependent branch, or, after a long enough run in one direction,
   * reads the two ranks it needs straight off the ring.
   */
  tail = lookbackTotal - ((lookbackTotal % 2) | 0);
  lim = (lookbackTotal > 13) ? lookbackTotal - 2 : 11;
  run = -1;
  dPrev = 0;
  trend = 0;
  last = inReal[startIdx - 1];
  /* From m = 32 retained values, layout 0 keeps slots 0..m-1 ONE BAR BEHIND:
   * the previous bar's update (remove rank pendDel, insert pendNew at pendPos
   * counted before the removal) is still pending and the spare slot m holds
   * pendNew. A bar searches that array and corrects its counts by two
   * compares, so its search does not wait on the previous bar's shift.
   * Layout 1 is a ring of all m+1 slots, rank r at slot head+r and the free
   * slot just before head; layout 2 is layout 1 with the pending update still
   * to apply. The ring pays for itself on a trending window, where a new
   * extreme arrives as the opposite one departs, and from 2048 values, where
   * moving the shorter way round halves the shift.
   */
  layout = +(lookbackTotal >= 2048);
  head = 0;
  runLen = 0;
  saving = 0;
  pendNew = sorted[0];
  pendOld = pendNew;
  pendDel = 0;
  pendPos = 1;
  hiV = (rank <= lookbackTotal) ? sorted[hiRank] : 0.0;
  loV = (rank > 1) ? sorted[loRank] : 0.0;
  /* Both scratch buffers hold copies and inReal is never read below i, so
   * inReal and outReal may be the same buffer.
   *
   * Every store to state sits BELOW the output store: the streaming peek
   * frame is this loop cut there.
   */
  outIdx = 0;
  while (i < endIdx) {
    newValue = inReal[i];
    /* The full window is the retained values with newValue inserted after
     * its equals, so its rank-th value is newValue clamped to the retained
     * values of rank rank-1 (loV) and rank (hiV).
     */
    result = newValue;
    if (rank <= lookbackTotal) {
      result = (result < hiV) ? result : hiV;
    }
    if (rank > 1) {
      result = (result < loV) ? loV : result;
    }
    outIdx += 1;
    ring[ring_Idx] = newValue;
    ring_Idx++;
    if (ring_Idx > maxIdx_ring) {
      ring_Idx = 0;
    }
    oldValue = ring[ring_Idx];
    if (lookbackTotal < 32) {
      if (lookbackTotal === 1) {
        sorted[0] = newValue;
        hiV = newValue;
        loV = newValue;
      } else {
        /* 0/1 arithmetic, not conditional assignments: gcc threads those
         * into a branch on newValue < last, a coin flip on random data.
         * run starts at -1 so the first step cannot count twice.
         */
        dnStep = +(newValue < last);
        same = +(dnStep === dPrev);
        run = (((run + 1) * same) | 0);
        dPrev = dnStep;
        last = newValue;
        if (run >= lim) {
          /* The ring is then the sorted order, from its oldest slot on
           * a rising run and from its newest on a falling one, which
           * must be strict: read newest first, equal values would come
           * out in reverse age order. sorted is left stale until the
           * run breaks.
           */
          run = lim;
          if (dnStep === 0) {
            trend = 1;
            jh = ring_Idx + rank;
            if (jh >= optInTimePeriod) {
              jh -= optInTimePeriod;
            }
            jl = (jh === 0) ? lookbackTotal : jh - 1;
          } else {
            trend = 2;
            jh = ring_Idx + (optInTimePeriod - rank);
            if (jh >= optInTimePeriod) {
              jh -= optInTimePeriod;
            }
            jl = (jh === lookbackTotal) ? 0 : jh + 1;
          }
          if (rank <= lookbackTotal) {
            hiV = ring[jh];
          }
          if (rank > 1) {
            loV = ring[jl];
          }
        } else {
          if (trend !== 0) {
            if (trend === 1) {
              j = ring_Idx;
              k = 0;
              while (k < lookbackTotal) {
                sorted[k] = ring[j];
                j = (j === lookbackTotal) ? 0 : j + 1;
                k += 1;
              }
            } else {
              j = ring_Idx + lookbackTotal - 1;
              if (j >= optInTimePeriod) {
                j -= optInTimePeriod;
              }
              k = 0;
              while (k < lookbackTotal) {
                sorted[k] = ring[j];
                j = (j === 0) ? lookbackTotal : j - 1;
                k += 1;
              }
            }
            trend = 0;
          }
          /* With D the retained values less oldValue, slot k becomes
           * max(D[k-1], min(newValue, D[k])). The spare slot stands in
           * for D past the end.
           */
          sorted[lookbackTotal] = newValue;
          cur = sorted[0];
          prv = (newValue < cur) ? newValue : cur;
          k = 0;
          do {
            nxt = sorted[k + 1];
            nx2 = sorted[k + 2];
            ins = (cur < oldValue) ? cur : nxt;
            in2 = (nxt < oldValue) ? nxt : nx2;
            res = (newValue < ins) ? newValue : ins;
            sorted[k] = (prv > res) ? prv : res;
            res = (newValue < in2) ? newValue : in2;
            sorted[k + 1] = (ins > res) ? ins : res;
            prv = in2;
            cur = nx2;
            k += 2;
          } while (k < tail);
          sorted[tail] = (prv > newValue) ? prv : newValue;
          if (rank <= lookbackTotal) {
            hiV = sorted[hiRank];
          }
          if (rank > 1) {
            loV = sorted[loRank];
          }
        }
      }
    } else {
      if (layout !== 0) {
        if (layout === 2) {
          if (pendDel < pendPos) {
            for (k = pendDel; k < pendPos - 1; k += 1) {
              sorted[k] = sorted[k + 1];
            }
            sorted[pendPos - 1] = pendNew;
          } else {
            for (k = pendDel; k > pendPos; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            sorted[pendPos] = pendNew;
          }
          layout = 1;
        }
        freeSlot = (head === 0) ? lookbackTotal : head - 1;
        maxSlot = (freeSlot === 0) ? lookbackTotal : freeSlot - 1;
        nextSlot = (maxSlot === 0) ? lookbackTotal : maxSlot - 1;
        /* A new value tied with the minimum belongs after it, so only a
         * strictly smaller one may take the front.
         */
        if (newValue >= sorted[maxSlot] && oldValue <= sorted[head]) {
          sorted[freeSlot] = newValue;
          head = (head === lookbackTotal) ? 0 : head + 1;
        } else if (newValue < sorted[head] && oldValue > sorted[nextSlot]) {
          sorted[freeSlot] = newValue;
          head = freeSlot;
        } else if (saving > 0 || lookbackTotal >= 2048) {
          /* pos = retained values <= newValue, del = retained values <
           * oldValue, both searched from the free slot as rank -1.
           */
          bp = freeSlot;
          bq = bp;
          len = optInTimePeriod;
          while (len > 2) {
            half = (((len + 3) / 4) | 0);
            o3 = len - half;
            o2 = half + half;
            q1 = (bp < optInTimePeriod - half) ? bp + half : bp + half - optInTimePeriod;
            q2 = (bp < optInTimePeriod - o2) ? bp + o2 : bp + o2 - optInTimePeriod;
            q3 = (bp < optInTimePeriod - o3) ? bp + o3 : bp + o3 - optInTimePeriod;
            p1 = (bq < optInTimePeriod - half) ? bq + half : bq + half - optInTimePeriod;
            p2 = (bq < optInTimePeriod - o2) ? bq + o2 : bq + o2 - optInTimePeriod;
            p3 = (bq < optInTimePeriod - o3) ? bq + o3 : bq + o3 - optInTimePeriod;
            bp = (sorted[q1] <= newValue) ? q1 : bp;
            bp = (sorted[q2] <= newValue) ? q2 : bp;
            bp = (sorted[q3] <= newValue) ? q3 : bp;
            bq = (sorted[p1] < oldValue) ? p1 : bq;
            bq = (sorted[p2] < oldValue) ? p2 : bq;
            bq = (sorted[p3] < oldValue) ? p3 : bq;
            len = half;
          }
          if (len > 1) {
            sP = (bp < lookbackTotal) ? bp + 1 : 0;
            sQ = (bq < lookbackTotal) ? bq + 1 : 0;
            bp = (sorted[sP] <= newValue) ? sP : bp;
            bq = (sorted[sQ] < oldValue) ? sQ : bq;
          }
          pos = (bp >= freeSlot) ? bp - freeSlot : bp + optInTimePeriod - freeSlot;
          del = (bq >= freeSlot) ? bq - freeSlot : bq + optInTimePeriod - freeSlot;
          gain = (del < pos) ? pos - 1 - del : del - pos;
          seg = lookbackTotal + ((((lookbackTotal / 4) | 0) * 3) | 0);
          saving = (saving + gain + gain > seg) ? saving + gain + gain - seg : 0;
          saving = (saving < ((lookbackTotal * 16) | 0)) ? saving : ((lookbackTotal * 16) | 0);
          /* The hole left by oldValue travels to newValue's place the
           * shorter way round; going through the free slot moves head
           * by one.
           */
          slot = head + del;
          if (slot >= optInTimePeriod) {
            slot -= optInTimePeriod;
          }
          if (del < pos) {
            cnt = pos - 1 - del;
            dn = 1;
          } else {
            cnt = del - pos;
            dn = 0;
          }
          if (cnt + cnt > lookbackTotal) {
            cnt = lookbackTotal - cnt;
            dn = 1 - dn;
            if (dn === 1) {
              head = freeSlot;
            } else {
              head = (head === lookbackTotal) ? 0 : head + 1;
            }
          }
          if (dn === 1) {
            room = lookbackTotal - slot;
            if (cnt <= room) {
              e = slot + cnt;
              for (k = slot; k < e; k += 1) {
                sorted[k] = sorted[k + 1];
              }
              slot = e;
            } else {
              for (k = slot; k < lookbackTotal; k += 1) {
                sorted[k] = sorted[k + 1];
              }
              sorted[lookbackTotal] = sorted[0];
              e = cnt - room - 1;
              for (k = 0; k < e; k += 1) {
                sorted[k] = sorted[k + 1];
              }
              slot = e;
            }
          } else if (cnt <= slot) {
            e = slot - cnt;
            for (k = slot; k > e; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            slot = e;
          } else {
            for (k = slot; k > 0; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            sorted[0] = sorted[lookbackTotal];
            e = lookbackTotal - (cnt - slot - 1);
            for (k = lookbackTotal; k > e; k -= 1) {
              sorted[k] = sorted[k - 1];
            }
            slot = e;
          }
          sorted[slot] = newValue;
        } else {
          /* Back to layout 0: rotate head to slot 0 by three
           * reversals, then carry an empty pending update.
           */
          if (head !== 0) {
            k = 0;
            e = head - 1;
            while (k < e) {
              held = sorted[k];
              sorted[k] = sorted[e];
              sorted[e] = held;
              k += 1;
              e -= 1;
            }
            k = head;
            e = lookbackTotal;
            while (k < e) {
              held = sorted[k];
              sorted[k] = sorted[e];
              sorted[e] = held;
              k += 1;
              e -= 1;
            }
            k = 0;
            e = lookbackTotal;
            while (k < e) {
              held = sorted[k];
              sorted[k] = sorted[e];
              sorted[e] = held;
              k += 1;
              e -= 1;
            }
            head = 0;
          }
          pendNew = sorted[0];
          pendOld = pendNew;
          pendDel = 0;
          pendPos = 1;
          sorted[lookbackTotal] = pendNew;
          layout = 0;
          runLen = 0;
        }
      }
      if (layout === 0) {
        /* Branchless four-way search of the lagging array, no wrap. */
        pos = 0;
        del = 0;
        len = optInTimePeriod;
        while (len > 2) {
          half = (((len + 3) / 4) | 0);
          o3 = len - half;
          o2 = half + half;
          t1 = pos + half;
          t2 = pos + o2;
          t3 = pos + o3;
          u1 = del + half;
          u2 = del + o2;
          u3 = del + o3;
          pos = (sorted[t1 - 1] <= newValue) ? t1 : pos;
          pos = (sorted[t2 - 1] <= newValue) ? t2 : pos;
          pos = (sorted[t3 - 1] <= newValue) ? t3 : pos;
          del = (sorted[u1 - 1] < oldValue) ? u1 : del;
          del = (sorted[u2 - 1] < oldValue) ? u2 : del;
          del = (sorted[u3 - 1] < oldValue) ? u3 : del;
          len = half;
        }
        /* Increments, not selects: gcc turns the select into a jump. */
        if (len > 1) {
          pos += +(sorted[pos] <= newValue);
          del += +(sorted[del] < oldValue);
        }
        pos += +(pendNew <= newValue);
        del += +(pendNew < oldValue);
        dp = +(pendOld <= newValue);
        dq = +(pendOld < oldValue);
        /* Clamped although exact for finite input: a NaN makes the counts
         * disagree with the corrections, and they index the shift below.
         */
        pos = (pos > dp) ? pos - dp : 0;
        del = (del > dq) ? del - dq : 0;
        pos = (pos < lookbackTotal) ? pos : lookbackTotal;
        del = (del < lookbackTotal) ? del : lookbackTotal;
        if (pendDel < pendPos) {
          for (k = pendDel; k < pendPos - 1; k += 1) {
            sorted[k] = sorted[k + 1];
          }
          sorted[pendPos - 1] = pendNew;
        } else {
          for (k = pendDel; k > pendPos; k -= 1) {
            sorted[k] = sorted[k - 1];
          }
          sorted[pendPos] = pendNew;
        }
        sorted[lookbackTotal] = newValue;
        pendPos = pos;
        pendDel = del;
        pendNew = newValue;
        pendOld = oldValue;
        /* Leave for the ring after four bars that each add a new extreme
         * as the opposite one departs, or, from 300 values, while the
         * shift the ring would save keeps exceeding 3/4 of the window.
         */
        runLen = (pos === del + lookbackTotal || del === pos + lookbackTotal - 1) ? runLen + 1 : 0;
        if (lookbackTotal >= 300) {
          gain = (del < pos) ? pos - 1 - del : del - pos;
          seg = lookbackTotal + ((((lookbackTotal / 4) | 0) * 3) | 0);
          saving = (saving + gain + gain > seg) ? saving + gain + gain - seg : 0;
        }
        if (runLen >= 4 || saving > ((lookbackTotal * 8) | 0)) {
          layout = 2;
        }
      }
      if (layout !== 1) {
        pp = (pendDel < pendPos) ? pendPos - 1 : pendPos;
        hiSlot = (hiRank > pp) ? hiRank - 1 : hiRank;
        hiSlot += +(hiSlot >= pendDel);
        hiSlot = (hiRank === pp) ? lookbackTotal : hiSlot;
        loSlot = (loRank > pp) ? loRank - 1 : loRank;
        loSlot += +(loSlot >= pendDel);
        loSlot = (loRank === pp) ? lookbackTotal : loSlot;
      } else {
        hiSlot = head + hiRank;
        if (hiSlot >= optInTimePeriod) {
          hiSlot -= optInTimePeriod;
        }
        loSlot = (hiSlot === 0) ? lookbackTotal : hiSlot - 1;
      }
      if (rank <= lookbackTotal) {
        hiV = sorted[hiSlot];
      }
      if (rank > 1) {
        loV = sorted[loSlot];
      }
    }
    i += 1;
  }
  newValue = inReal[i];
  /* The full window is the retained values with newValue inserted after
   * its equals, so its rank-th value is newValue clamped to the retained
   * values of rank rank-1 (loV) and rank (hiV).
   */
  result = newValue;
  if (rank <= lookbackTotal) {
    result = (result < hiV) ? result : hiV;
  }
  if (rank > 1) {
    result = (result < loV) ? loV : result;
  }
  outReal[0] = result;
  outIdx += 1;
  ring[ring_Idx] = newValue;
  ring_Idx++;
  if (ring_Idx > maxIdx_ring) {
    ring_Idx = 0;
  }
  oldValue = ring[ring_Idx];
  if (lookbackTotal < 32) {
    if (lookbackTotal === 1) {
      sorted[0] = newValue;
      hiV = newValue;
      loV = newValue;
    } else {
      /* 0/1 arithmetic, not conditional assignments: gcc threads those
       * into a branch on newValue < last, a coin flip on random data.
       * run starts at -1 so the first step cannot count twice.
       */
      dnStep = +(newValue < last);
      same = +(dnStep === dPrev);
      run = (((run + 1) * same) | 0);
      dPrev = dnStep;
      last = newValue;
      if (run >= lim) {
        /* The ring is then the sorted order, from its oldest slot on
         * a rising run and from its newest on a falling one, which
         * must be strict: read newest first, equal values would come
         * out in reverse age order. sorted is left stale until the
         * run breaks.
         */
        run = lim;
        if (dnStep === 0) {
          trend = 1;
          jh = ring_Idx + rank;
          if (jh >= optInTimePeriod) {
            jh -= optInTimePeriod;
          }
          jl = (jh === 0) ? lookbackTotal : jh - 1;
        } else {
          trend = 2;
          jh = ring_Idx + (optInTimePeriod - rank);
          if (jh >= optInTimePeriod) {
            jh -= optInTimePeriod;
          }
          jl = (jh === lookbackTotal) ? 0 : jh + 1;
        }
        if (rank <= lookbackTotal) {
          hiV = ring[jh];
        }
        if (rank > 1) {
          loV = ring[jl];
        }
      } else {
        if (trend !== 0) {
          if (trend === 1) {
            j = ring_Idx;
            k = 0;
            while (k < lookbackTotal) {
              sorted[k] = ring[j];
              j = (j === lookbackTotal) ? 0 : j + 1;
              k += 1;
            }
          } else {
            j = ring_Idx + lookbackTotal - 1;
            if (j >= optInTimePeriod) {
              j -= optInTimePeriod;
            }
            k = 0;
            while (k < lookbackTotal) {
              sorted[k] = ring[j];
              j = (j === 0) ? lookbackTotal : j - 1;
              k += 1;
            }
          }
          trend = 0;
        }
        /* With D the retained values less oldValue, slot k becomes
         * max(D[k-1], min(newValue, D[k])). The spare slot stands in
         * for D past the end.
         */
        sorted[lookbackTotal] = newValue;
        cur = sorted[0];
        prv = (newValue < cur) ? newValue : cur;
        k = 0;
        do {
          nxt = sorted[k + 1];
          nx2 = sorted[k + 2];
          ins = (cur < oldValue) ? cur : nxt;
          in2 = (nxt < oldValue) ? nxt : nx2;
          res = (newValue < ins) ? newValue : ins;
          sorted[k] = (prv > res) ? prv : res;
          res = (newValue < in2) ? newValue : in2;
          sorted[k + 1] = (ins > res) ? ins : res;
          prv = in2;
          cur = nx2;
          k += 2;
        } while (k < tail);
        sorted[tail] = (prv > newValue) ? prv : newValue;
        if (rank <= lookbackTotal) {
          hiV = sorted[hiRank];
        }
        if (rank > 1) {
          loV = sorted[loRank];
        }
      }
    }
  } else {
    if (layout !== 0) {
      if (layout === 2) {
        if (pendDel < pendPos) {
          for (k = pendDel; k < pendPos - 1; k += 1) {
            sorted[k] = sorted[k + 1];
          }
          sorted[pendPos - 1] = pendNew;
        } else {
          for (k = pendDel; k > pendPos; k -= 1) {
            sorted[k] = sorted[k - 1];
          }
          sorted[pendPos] = pendNew;
        }
        layout = 1;
      }
      freeSlot = (head === 0) ? lookbackTotal : head - 1;
      maxSlot = (freeSlot === 0) ? lookbackTotal : freeSlot - 1;
      nextSlot = (maxSlot === 0) ? lookbackTotal : maxSlot - 1;
      /* A new value tied with the minimum belongs after it, so only a
       * strictly smaller one may take the front.
       */
      if (newValue >= sorted[maxSlot] && oldValue <= sorted[head]) {
        sorted[freeSlot] = newValue;
        head = (head === lookbackTotal) ? 0 : head + 1;
      } else if (newValue < sorted[head] && oldValue > sorted[nextSlot]) {
        sorted[freeSlot] = newValue;
        head = freeSlot;
      } else if (saving > 0 || lookbackTotal >= 2048) {
        /* pos = retained values <= newValue, del = retained values <
         * oldValue, both searched from the free slot as rank -1.
         */
        bp = freeSlot;
        bq = bp;
        len = optInTimePeriod;
        while (len > 2) {
          half = (((len + 3) / 4) | 0);
          o3 = len - half;
          o2 = half + half;
          q1 = (bp < optInTimePeriod - half) ? bp + half : bp + half - optInTimePeriod;
          q2 = (bp < optInTimePeriod - o2) ? bp + o2 : bp + o2 - optInTimePeriod;
          q3 = (bp < optInTimePeriod - o3) ? bp + o3 : bp + o3 - optInTimePeriod;
          p1 = (bq < optInTimePeriod - half) ? bq + half : bq + half - optInTimePeriod;
          p2 = (bq < optInTimePeriod - o2) ? bq + o2 : bq + o2 - optInTimePeriod;
          p3 = (bq < optInTimePeriod - o3) ? bq + o3 : bq + o3 - optInTimePeriod;
          bp = (sorted[q1] <= newValue) ? q1 : bp;
          bp = (sorted[q2] <= newValue) ? q2 : bp;
          bp = (sorted[q3] <= newValue) ? q3 : bp;
          bq = (sorted[p1] < oldValue) ? p1 : bq;
          bq = (sorted[p2] < oldValue) ? p2 : bq;
          bq = (sorted[p3] < oldValue) ? p3 : bq;
          len = half;
        }
        if (len > 1) {
          sP = (bp < lookbackTotal) ? bp + 1 : 0;
          sQ = (bq < lookbackTotal) ? bq + 1 : 0;
          bp = (sorted[sP] <= newValue) ? sP : bp;
          bq = (sorted[sQ] < oldValue) ? sQ : bq;
        }
        pos = (bp >= freeSlot) ? bp - freeSlot : bp + optInTimePeriod - freeSlot;
        del = (bq >= freeSlot) ? bq - freeSlot : bq + optInTimePeriod - freeSlot;
        gain = (del < pos) ? pos - 1 - del : del - pos;
        seg = lookbackTotal + ((((lookbackTotal / 4) | 0) * 3) | 0);
        saving = (saving + gain + gain > seg) ? saving + gain + gain - seg : 0;
        saving = (saving < ((lookbackTotal * 16) | 0)) ? saving : ((lookbackTotal * 16) | 0);
        /* The hole left by oldValue travels to newValue's place the
         * shorter way round; going through the free slot moves head
         * by one.
         */
        slot = head + del;
        if (slot >= optInTimePeriod) {
          slot -= optInTimePeriod;
        }
        if (del < pos) {
          cnt = pos - 1 - del;
          dn = 1;
        } else {
          cnt = del - pos;
          dn = 0;
        }
        if (cnt + cnt > lookbackTotal) {
          cnt = lookbackTotal - cnt;
          dn = 1 - dn;
          if (dn === 1) {
            head = freeSlot;
          } else {
            head = (head === lookbackTotal) ? 0 : head + 1;
          }
        }
        if (dn === 1) {
          room = lookbackTotal - slot;
          if (cnt <= room) {
            e = slot + cnt;
            for (k = slot; k < e; k += 1) {
              sorted[k] = sorted[k + 1];
            }
            slot = e;
          } else {
            for (k = slot; k < lookbackTotal; k += 1) {
              sorted[k] = sorted[k + 1];
            }
            sorted[lookbackTotal] = sorted[0];
            e = cnt - room - 1;
            for (k = 0; k < e; k += 1) {
              sorted[k] = sorted[k + 1];
            }
            slot = e;
          }
        } else if (cnt <= slot) {
          e = slot - cnt;
          for (k = slot; k > e; k -= 1) {
            sorted[k] = sorted[k - 1];
          }
          slot = e;
        } else {
          for (k = slot; k > 0; k -= 1) {
            sorted[k] = sorted[k - 1];
          }
          sorted[0] = sorted[lookbackTotal];
          e = lookbackTotal - (cnt - slot - 1);
          for (k = lookbackTotal; k > e; k -= 1) {
            sorted[k] = sorted[k - 1];
          }
          slot = e;
        }
        sorted[slot] = newValue;
      } else {
        /* Back to layout 0: rotate head to slot 0 by three
         * reversals, then carry an empty pending update.
         */
        if (head !== 0) {
          k = 0;
          e = head - 1;
          while (k < e) {
            held = sorted[k];
            sorted[k] = sorted[e];
            sorted[e] = held;
            k += 1;
            e -= 1;
          }
          k = head;
          e = lookbackTotal;
          while (k < e) {
            held = sorted[k];
            sorted[k] = sorted[e];
            sorted[e] = held;
            k += 1;
            e -= 1;
          }
          k = 0;
          e = lookbackTotal;
          while (k < e) {
            held = sorted[k];
            sorted[k] = sorted[e];
            sorted[e] = held;
            k += 1;
            e -= 1;
          }
          head = 0;
        }
        pendNew = sorted[0];
        pendOld = pendNew;
        pendDel = 0;
        pendPos = 1;
        sorted[lookbackTotal] = pendNew;
        layout = 0;
        runLen = 0;
      }
    }
    if (layout === 0) {
      /* Branchless four-way search of the lagging array, no wrap. */
      pos = 0;
      del = 0;
      len = optInTimePeriod;
      while (len > 2) {
        half = (((len + 3) / 4) | 0);
        o3 = len - half;
        o2 = half + half;
        t1 = pos + half;
        t2 = pos + o2;
        t3 = pos + o3;
        u1 = del + half;
        u2 = del + o2;
        u3 = del + o3;
        pos = (sorted[t1 - 1] <= newValue) ? t1 : pos;
        pos = (sorted[t2 - 1] <= newValue) ? t2 : pos;
        pos = (sorted[t3 - 1] <= newValue) ? t3 : pos;
        del = (sorted[u1 - 1] < oldValue) ? u1 : del;
        del = (sorted[u2 - 1] < oldValue) ? u2 : del;
        del = (sorted[u3 - 1] < oldValue) ? u3 : del;
        len = half;
      }
      /* Increments, not selects: gcc turns the select into a jump. */
      if (len > 1) {
        pos += +(sorted[pos] <= newValue);
        del += +(sorted[del] < oldValue);
      }
      pos += +(pendNew <= newValue);
      del += +(pendNew < oldValue);
      dp = +(pendOld <= newValue);
      dq = +(pendOld < oldValue);
      /* Clamped although exact for finite input: a NaN makes the counts
       * disagree with the corrections, and they index the shift below.
       */
      pos = (pos > dp) ? pos - dp : 0;
      del = (del > dq) ? del - dq : 0;
      pos = (pos < lookbackTotal) ? pos : lookbackTotal;
      del = (del < lookbackTotal) ? del : lookbackTotal;
      if (pendDel < pendPos) {
        for (k = pendDel; k < pendPos - 1; k += 1) {
          sorted[k] = sorted[k + 1];
        }
        sorted[pendPos - 1] = pendNew;
      } else {
        for (k = pendDel; k > pendPos; k -= 1) {
          sorted[k] = sorted[k - 1];
        }
        sorted[pendPos] = pendNew;
      }
      sorted[lookbackTotal] = newValue;
      pendPos = pos;
      pendDel = del;
      pendNew = newValue;
      pendOld = oldValue;
      /* Leave for the ring after four bars that each add a new extreme
       * as the opposite one departs, or, from 300 values, while the
       * shift the ring would save keeps exceeding 3/4 of the window.
       */
      runLen = (pos === del + lookbackTotal || del === pos + lookbackTotal - 1) ? runLen + 1 : 0;
      if (lookbackTotal >= 300) {
        gain = (del < pos) ? pos - 1 - del : del - pos;
        seg = lookbackTotal + ((((lookbackTotal / 4) | 0) * 3) | 0);
        saving = (saving + gain + gain > seg) ? saving + gain + gain - seg : 0;
      }
      if (runLen >= 4 || saving > ((lookbackTotal * 8) | 0)) {
        layout = 2;
      }
    }
    if (layout !== 1) {
      pp = (pendDel < pendPos) ? pendPos - 1 : pendPos;
      hiSlot = (hiRank > pp) ? hiRank - 1 : hiRank;
      hiSlot += +(hiSlot >= pendDel);
      hiSlot = (hiRank === pp) ? lookbackTotal : hiSlot;
      loSlot = (loRank > pp) ? loRank - 1 : loRank;
      loSlot += +(loSlot >= pendDel);
      loSlot = (loRank === pp) ? lookbackTotal : loSlot;
    } else {
      hiSlot = head + hiRank;
      if (hiSlot >= optInTimePeriod) {
        hiSlot -= optInTimePeriod;
      }
      loSlot = (hiSlot === 0) ? lookbackTotal : hiSlot - 1;
    }
    if (rank <= lookbackTotal) {
      hiV = sorted[hiSlot];
    }
    if (rank > 1) {
      loV = sorted[loSlot];
    }
  }
  i += 1;
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_ring = maxIdx_ring + 1;
  if (capCb_ring > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_sorted = maxIdx_sorted + 1;
  if (capCb_sorted > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInPercentile = optInPercentile;
  sp.loV = loV;
  sp.hiV = hiV;
  sp.last = last;
  sp.pendNew = pendNew;
  sp.pendOld = pendOld;
  sp.lookbackTotal = lookbackTotal;
  sp.rank = rank;
  sp.hiRank = hiRank;
  sp.loRank = loRank;
  sp.tail = tail;
  sp.lim = lim;
  sp.run = run;
  sp.dPrev = dPrev;
  sp.trend = trend;
  sp.layout = layout;
  sp.head = head;
  sp.pendPos = pendPos;
  sp.pendDel = pendDel;
  sp.runLen = runLen;
  sp.saving = saving;
  sp.ring_Idx = ring_Idx;
  sp.maxIdx_ring = maxIdx_ring;
  sp.sorted_Idx = sorted_Idx;
  sp.maxIdx_sorted = maxIdx_sorted;
  sp.cb_ring = ring;
  sp.cb_sorted = sorted;
  sp.cur_outReal = outReal[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function percentileOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentile: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): PercentileStream {
  const sp = PercentileStream.of(core);
  const retCode = percentileOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PERCENTILE openAndFill', inReal.length, startIdx, percentileLookbackPositional(optInTimePeriod, optInPercentile, core));
  }
  if (retCode === RetCode.BAD_PARAM && percentileLookbackPositional(optInTimePeriod, optInPercentile, core) < 0) {
    throw rejectedParams('PERCENTILE openAndFill', PARAM_RANGES, optInTimePeriod, optInPercentile);
  }
  throw streamFailure('PERCENTILE openAndFill', retCode);
}

/** @internal */
export function percentileOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentile: number,
): PercentileStream {
  const sp = PercentileStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = percentileOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, sink_outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PERCENTILE open', inReal.length, startIdx, percentileLookbackPositional(optInTimePeriod, optInPercentile, core));
  }
  if (retCode === RetCode.BAD_PARAM && percentileLookbackPositional(optInTimePeriod, optInPercentile, core) < 0) {
    throw rejectedParams('PERCENTILE open', PARAM_RANGES, optInTimePeriod, optInPercentile);
  }
  throw streamFailure('PERCENTILE open', retCode);
}

/** @internal */
export function percentileOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInPercentile: number,
  core: Core = Core.DEFAULT,
): PercentileStream {
  optInTimePeriod = requireInt32('PERCENTILE open', 'timePeriod', optInTimePeriod);
  optInPercentile = requireReal('PERCENTILE open', 'percentile', optInPercentile);
  requireArgument('PERCENTILE open', 'real', inReal);
  requireHistory('PERCENTILE open', 'real', inReal.length);
  return percentileOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInPercentile);
}

/** @internal */
export function percentileOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInPercentile: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): PercentileStream {
  optInTimePeriod = requireInt32('PERCENTILE openAndFill', 'timePeriod', optInTimePeriod);
  optInPercentile = requireReal('PERCENTILE openAndFill', 'percentile', optInPercentile);
  requireArgument('PERCENTILE openAndFill', 'real', inReal);
  requireHistory('PERCENTILE openAndFill', 'real', inReal.length);
  const guardLookback = percentileLookbackPositional(optInTimePeriod, optInPercentile, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTILE openAndFill', PARAM_RANGES, optInTimePeriod, optInPercentile);
  }
  const guardOutLen = openFillCount('PERCENTILE openAndFill', inReal.length, guardLookback);
  requireOutput('PERCENTILE openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('PERCENTILE openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('PERCENTILE openAndFill', 'outReal', 'real');
  }
  return percentileOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInPercentile, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live PERCENTILE stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link percentile} there.
 *
 * @param real - Warm-up history. Source series to take the percentile of.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PercentileOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `percentileLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a real parameter that is not a number or
 *   a parameter outside its range.
 *
 * @example
 * ```ts
 * import { percentileOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = percentileOpen(series, { timePeriod: 100, percentile: 50 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function percentileOpen(real: ArrayLike<number>, options?: PercentileOptions): PercentileStream {
  const o = percentileOptionsOf('PERCENTILE open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInPercentile = orDefault(o.percentile, Core.REAL_DEFAULT);
  const core = coreOf('PERCENTILE open', o.core);
  return percentileOpenPositional(real, optInTimePeriod, optInPercentile, core);
}

/**
 * {@link percentileOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link percentile}.
 *
 * @param real - Warm-up history. Source series to take the percentile of.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link PercentileOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link percentile} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `percentileLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a real parameter that is not a number, a
 *   parameter outside its range or a buffer too short, of the wrong type or starting
 *   where another buffer or a `Float64Array` input starts, or, on a history long
 *   enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { percentileOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = percentileOpenAndFill(series, {
 *   timePeriod: 100,
 *   percentile: 50,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function percentileOpenAndFill(real: ArrayLike<number>, options?: PercentileOptions): PercentileResult & { stream: PercentileStream } {
  const o = percentileOptionsOf('PERCENTILE openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInPercentile = orDefault(o.percentile, Core.REAL_DEFAULT);
  const core = coreOf('PERCENTILE openAndFill', o.core);
  const capacity = fillCapacity(percentileLookbackPositional(optInTimePeriod, optInPercentile, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = percentileOpenAndFillPositional(real, optInTimePeriod, optInPercentile, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
