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
 *  090426 MF,CC  First version (issue #368).
 *  092226 MF,CC  O(1) read, binary search from 256 values, one shift per bar (issue #435).
 *  092326 MF,CC  Branchless update kernels, merge-sorted first window (issue #435).
 *  092426 MF,CC  Rust stream tier takes the branchless kernels too (issue #439).
 *  092426 MF,CC  Default period 100, and stack buffers sized to it (issue #437).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, percentileLookbackPositional, percentileOptionsOf } from '../shared/percentile.ts';
import type { PercentileOptions, PercentileResult, percentileLookback } from '../shared/percentile.ts';

let percentile_ring_slot: Float64Array | null = null;
let percentile_sorted_slot: Float64Array | null = null;

/** @internal */
export function percentileImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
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
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 100;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentile === Core.REAL_DEFAULT) {
    optInPercentile = 50.0;
  } else if ((optInPercentile = +optInPercentile, !(optInPercentile >= 0e0 && optInPercentile <= 1e2))) {
    return RetCode.BAD_PARAM;
  }
  /* The window is carried twice: "ring" by age, "sorted" by value. */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 100) {
    ring = percentile_ring_slot ?? new Float64Array(100);
    percentile_ring_slot = null;
  } else {
    ring = new Float64Array(optInTimePeriod);
  }
  if (ring.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_ring = optInTimePeriod - 1;
  ring_Idx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 100) {
    sorted = percentile_sorted_slot ?? new Float64Array(100);
    percentile_sorted_slot = null;
  } else {
    sorted = new Float64Array(optInTimePeriod);
  }
  if (sorted.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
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
    outReal[outIdx] = result;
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
  if (ring.length === 100) {
    percentile_ring_slot = ring;
  }
  if (sorted.length === 100) {
    percentile_sorted_slot = sorted;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function percentilePositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInPercentile: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PERCENTILE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PERCENTILE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('PERCENTILE', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInPercentile !== 'number') {
    optInPercentile = requireReal('PERCENTILE', 'percentile', optInPercentile);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PERCENTILE', startIdx, endIdx);
  }
  const guardLookback = percentileLookbackPositional(optInTimePeriod, optInPercentile, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTILE', PARAM_RANGES, optInTimePeriod, optInPercentile);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('PERCENTILE', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('PERCENTILE', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('PERCENTILE', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = percentileImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PERCENTILE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Rolling percentile by the nearest-rank method: sort the trailing window
 * ascending and report the value whose 1-based ordinal rank is the P-th percentile
 * of the window size. The result is always a value that actually occurred in the
 * window, never an interpolation, so it stays on the price scale and never invents
 * a level the series never traded at. At P = 50 with an odd window it is the
 * rolling median; at the extremes it degenerates to the rolling minimum and
 * maximum.
 *
 * Formula and more info at
 * [ta-lib.org/functions/percentile](https://ta-lib.org/functions/percentile).
 *
 * **Notes**
 * - The nearest-rank method is one of several incompatible percentile conventions.
 *   The linear-interpolation family (Hyndman & Fan type 7, the default of most
 *   statistical packages, and TradingView's `ta.percentile_linear_interpolation`)
 *   reports a weighted blend of two neighbouring order statistics and can emit a
 *   value that never occurred. That is a different indicator, not a mode of this
 *   one: PERCENTILE's parameter list is fixed at a window and a percentage, and a
 *   method selector cannot be appended to it later without changing the function's
 *   arity.
 * - A tail percentile rests on the few values beyond it: at N = 30, P = 95 is the
 *   second-largest value in the window. For a stable estimate keep about ten
 *   values beyond the percentile, N ≥ 1000 / min(P, 100 − P): 100 bars at P = 10
 *   or 90, 200 at P = 5 or 95.
 * - Every input value in the window must be finite. A NaN makes every comparison
 *   against it false, which breaks the ordering the rank index is read from.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link percentileLookback} is a success with empty outputs.
 *
 * @param real - Source series to take the percentile of.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link PercentileOptions}.
 * @returns `begIdx` and the values; see {@link PercentileResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { percentile } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = percentile(series, {
 *   timePeriod: 100,
 *   percentile: 50,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 */
export function percentile(real: ArrayLike<number>, options?: PercentileOptions): PercentileResult {
  const o = percentileOptionsOf('PERCENTILE', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('PERCENTILE', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInPercentile = orDefault(o.percentile, Core.REAL_DEFAULT);
  const core = coreOf('PERCENTILE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('PERCENTILE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('PERCENTILE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('PERCENTILE', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInPercentile !== 'number') {
    optInPercentile = requireReal('PERCENTILE', 'percentile', optInPercentile);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('PERCENTILE', startIdx, endIdx);
  }
  const guardLookback = percentileLookbackPositional(optInTimePeriod, optInPercentile, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTILE', PARAM_RANGES, optInTimePeriod, optInPercentile);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('PERCENTILE', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('PERCENTILE', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('PERCENTILE', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = percentileImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('PERCENTILE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
