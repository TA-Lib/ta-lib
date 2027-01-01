// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  091526 KL     First version (proposal-drafts issue #73).
 *  092226 MF,CC  Binary search above 128 values, one shift per bar (issue #432).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, medianLookbackPositional, medianOptionsOf } from '../shared/median.ts';
import type { MedianOptions, MedianResult, medianLookback } from '../shared/median.ts';

let median_ring_slot: Float64Array | null = null;
let median_sorted_slot: Float64Array | null = null;

/** @internal */
export function medianImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let newValue = 0;
  let oldValue = 0;
  let result = 0;
  let lower = 0;
  let upper = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let pos = 0;
  let nbSorted = 0;
  let lowerIdx = 0;
  let upperIdx = 0;
  let lo = 0;
  let hi = 0;
  let mid = 0;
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
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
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
  if (optInTimePeriod <= 256) {
    ring = median_ring_slot ?? new Float64Array(256);
    median_ring_slot = null;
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
  if (optInTimePeriod <= 256) {
    sorted = median_sorted_slot ?? new Float64Array(256);
    median_sorted_slot = null;
  } else {
    sorted = new Float64Array(optInTimePeriod);
  }
  if (sorted.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  /* Never read: set so two handles opened over the same bars hold the same
   * state.
   */
  sorted[lookbackTotal] = 0.0;
  /* The two central ordinals, zero-based; the same slot at odd n. */
  lowerIdx = (((optInTimePeriod - 1) / 2) | 0);
  upperIdx = ((optInTimePeriod / 2) | 0);
  nbSorted = 0;
  i = startIdx - lookbackTotal;
  while (i < startIdx) {
    newValue = inReal[i];
    if (lookbackTotal < 128) {
      j = nbSorted;
      while (j > 0 && sorted[j - 1] > newValue) {
        sorted[j] = sorted[j - 1];
        j -= 1;
      }
    } else {
      lo = 0;
      hi = nbSorted;
      while (lo < hi) {
        mid = (((lo + hi) / 2) | 0);
        if (sorted[mid] <= newValue) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      j = nbSorted;
      while (j > lo) {
        sorted[j] = sorted[j - 1];
        j -= 1;
      }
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
  /* Both scratch buffers hold copies and inReal is never read below i, so
   * inReal and outReal may be the same buffer.
   *
   * Every buffer store sits BELOW the output store: deriving the whole answer
   * read-only above it is what lets the streaming peek frame drop the state
   * update.
   *
   * Below 128 values a linear scan beats a binary search: one mispredicted
   * loop exit costs less than log2(n) unpredictable halvings.
   */
  outIdx = 0;
  do {
    newValue = inReal[i];
    /* pos counts the retained values <= newValue, so the full window is
     * sorted[0..pos-1], newValue, sorted[pos..].
     */
    if (lookbackTotal < 128) {
      pos = 0;
      while (pos < lookbackTotal && sorted[pos] <= newValue) {
        pos += 1;
      }
    } else {
      lo = 0;
      hi = lookbackTotal;
      while (lo < hi) {
        mid = (((lo + hi) / 2) | 0);
        if (sorted[mid] <= newValue) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      pos = lo;
    }
    if (lowerIdx < pos) {
      lower = sorted[lowerIdx];
    } else if (lowerIdx === pos) {
      lower = newValue;
    } else {
      lower = sorted[lowerIdx - 1];
    }
    if (upperIdx < pos) {
      upper = sorted[upperIdx];
    } else if (upperIdx === pos) {
      upper = newValue;
    } else {
      upper = sorted[upperIdx - 1];
    }
    /* At odd n both reads are one value; averaging it would overflow above
     * DBL_MAX/2.
     */
    if (lowerIdx === upperIdx) {
      result = lower;
    } else {
      result = (lower + upper) / 2.0;
    }
    outReal[outIdx] = result;
    outIdx += 1;
    ring[ring_Idx] = newValue;
    ring_Idx++;
    if (ring_Idx > maxIdx_ring) {
      ring_Idx = 0;
    }
    oldValue = ring[ring_Idx];
    /* j is the first retained value >= oldValue. Keep every run of equal
     * values in age order (newValue goes after its equals, as above): the
     * oldest of a run is then the departing value bit for bit, which is what
     * keeps -0.0 and 0.0 apart. Inserting before the equals instead changes
     * no value but flips the sign of some zero outputs.
     */
    if (lookbackTotal < 128) {
      j = 0;
      while (j < lookbackTotal && sorted[j] < oldValue) {
        j += 1;
      }
    } else {
      lo = 0;
      hi = lookbackTotal;
      while (lo < hi) {
        mid = (((lo + hi) / 2) | 0);
        if (sorted[mid] < oldValue) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      j = lo;
    }
    /* Evict oldValue and place newValue with one shift of the slots between
     * them.
     */
    if (j < pos) {
      while (j < pos - 1) {
        sorted[j] = sorted[j + 1];
        j += 1;
      }
      sorted[pos - 1] = newValue;
    } else {
      while (j > pos) {
        sorted[j] = sorted[j - 1];
        j -= 1;
      }
      sorted[pos] = newValue;
    }
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  if (ring.length === 256) {
    median_ring_slot = ring;
  }
  if (sorted.length === 256) {
    median_sorted_slot = sorted;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function medianPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MEDIAN', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MEDIAN', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MEDIAN', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MEDIAN', startIdx, endIdx);
  }
  const guardLookback = medianLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MEDIAN', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MEDIAN', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MEDIAN', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MEDIAN', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = medianImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MEDIAN', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The middle order statistic of the trailing window: the central value when
 * `timePeriod` is odd, the mean of the two central values when it is even. A
 * robust measure of central tendency — unlike
 * [`SMA`](https://ta-lib.org/functions/sma), a single spike moves it by at most
 * one rank however large the spike is, which is what makes it useful as a filter
 * rather than as a level. Not to be confused with
 * [`MEDPRICE`](https://ta-lib.org/functions/medprice), which is `(High + Low) / 2`
 * of one bar and is not an order statistic.
 *
 * Formula and more info at
 * [ta-lib.org/functions/median](https://ta-lib.org/functions/median).
 *
 * **Notes**
 * - This is not [`PERCENTILE`](https://ta-lib.org/functions/percentile) at 50.
 *   `PERCENTILE` reports the nearest rank, which at even `n` selects the **lower**
 *   of the two central values: on a 4-bar window of `1, 2, 3, 4` this function
 *   returns `2.5` and `PERCENTILE` returns `2`. At odd `n` the two agree bit for
 *   bit.
 * - At even `n` the output can therefore be a value the series never traded at,
 *   which is the deliberate opposite of `PERCENTILE`'s design property.
 * - `timePeriod` is not restricted to odd values: TA-Lib has no odd-only range
 *   mechanism, and it would surprise any caller reaching for a 20-bar median.
 * - Every input value must be finite. A NaN makes every comparison against it
 *   false, which breaks the order the window is kept in, and the output can stay
 *   wrong long after the NaN has left the window.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link medianLookback} is a success with empty outputs.
 *
 * @param real - The series to take the median of.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MedianOptions}.
 * @returns `begIdx` and the values; see {@link MedianResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { median } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = median(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`percentile`](https://ta-lib.org/functions/percentile)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 */
export function median(real: ArrayLike<number>, options?: MedianOptions): MedianResult {
  const o = medianOptionsOf('MEDIAN', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MEDIAN', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MEDIAN', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MEDIAN', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MEDIAN', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MEDIAN', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MEDIAN', startIdx, endIdx);
  }
  const guardLookback = medianLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MEDIAN', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MEDIAN', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MEDIAN', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('MEDIAN', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = medianImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MEDIAN', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
