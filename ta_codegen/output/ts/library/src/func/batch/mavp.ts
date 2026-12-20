// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  YV       Yvictor (@Yvictor)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  021807 MF     Initial Version
 *  072026 MF,CC  Fix #130. Stage results locally so in-place (outReal==inReal)
 *                calls no longer corrupt the input the ma() passes re-read.
 *  072626 MF,CC  #143. Group outputs by clamped period (counting sort) and
 *                bound each ma() pass at its period's last use.
 *  072726 MF,CC  #145. Index the bucket table relative to the smallest period
 *                used, and bound it so an off-contract period cannot overflow.
 *  080326 MF,CC  Split the size temp from the cast-fed period temp (#160).
 *  092526 MF,CC  #442. Allocate the multi-period buffers on that path only.
 *  100226 MF,CC  #497. An inverted window is refused with the range untouched.
 *  103026 YV,CC  Equal bounds skip the period clamp scan (PR #563).
 *  120226 MF,CC  Period clamp as selects, floor at 1 hoisted onto the bounds.
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64, scratchI32 } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { PARAM_RANGES, mavpLookbackPositional, mavpOptionsOf } from '../shared/mavp.ts';
import type { MavpOptions, MavpResult, mavpLookback } from '../shared/mavp.ts';

let mavp_bucketOfs_slot: Int32Array | null = null;
let mavp_localOutputArray_slot: Float64Array | null = null;
let mavp_localPeriodArray_slot: Int32Array | null = null;
let mavp_sortedIdx_slot: Int32Array | null = null;

/** @internal */
export function mavpImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  inPeriods: Float64Array,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  if (!(inReal.length + inPeriods.length + outReal.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let i = 0;
  let lookbackTotal = 0;
  let outputSize = 0;
  let firstOut = 0;
  let tempInt = 0;
  let curPeriod = 0;
  let tempPeriod = 0;
  let minPeriodReal = 0;
  let maxPeriodReal = 0;
  let firstOccurrence = 0;
  let lastOccurrence = 0;
  let bucketStart = 0;
  let bucketEnd = 0;
  let minUsed = 0;
  let maxUsed = 0;
  let localPeriodArray!: Int32Array;
  let sortedIdx!: Int32Array;
  let bucketOfs!: Int32Array;
  let localOutputArray!: Float64Array;
  let localFinalArray!: Float64Array;
  const localBegIdx = new MInteger();
  const localNbElement = new MInteger();
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInMinPeriod === Core.INTEGER_DEFAULT) {
    optInMinPeriod = 2;
  } else if (optInMinPeriod < 1 || optInMinPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMaxPeriod === Core.INTEGER_DEFAULT) {
    optInMaxPeriod = 30;
  } else if (optInMaxPeriod < 1 || optInMaxPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  /* An inverted period window (min above max) is an invalid parameter
   * combination: the per-bar clamp below would push a period above
   * optInMaxPeriod, exceeding the lookback and reading uninitialized
   * results. Reject it cleanly instead of returning garbage.
   */
  if (optInMinPeriod > optInMaxPeriod) {
    return RetCode.BAD_PARAM;
  }
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = maLookbackPositional(optInMaxPeriod, (optInMAType as MAType), core);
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
  /* Calculate exact output size. A dedicated temp: tempInt is the cast-fed
   * period below, which the Rust backend types SIGNED (#160) — reusing it
   * here would drag this index arithmetic into i32.
   */
  if (lookbackTotal > startIdx) {
    firstOut = lookbackTotal;
  } else {
    firstOut = startIdx;
  }
  if (firstOut > endIdx) {
    /* No output */
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outputSize = endIdx - firstOut + 1;
  localPeriodArray = scratchI32(mavp_localPeriodArray_slot, outputSize);
  mavp_localPeriodArray_slot = null;
  /* In-place defence (issue #130): each ma() pass below re-reads inReal over
   * the full range, so with outReal==inReal the results are staged in a
   * scratch buffer and copied once at the end. A regular call writes
   * straight to outReal and skips both the allocation and the copy.
   */
  if ((outReal === inReal)) {
    localFinalArray = new Float64Array(outputSize);
  } else {
    localFinalArray = outReal;
  }
  /* Read the caller array of period, truncate to min/max, and track the
   * range of periods actually used so all later work is sized by the data,
   * not by optInMaxPeriod. The floor at 1 on both real bounds (and on
   * minUsed's start value) keeps a period below 1 from indexing the
   * occurrence tables out of range.
   * mavp.yaml's period range starts at 1, so it is inert through the API;
   * it is kept because this file is the source of truth for every backend
   * and it makes the shared source safe by construction rather than by
   * trusting each backend's prologue to be identical.
   */
  minUsed = optInMaxPeriod;
  if (minUsed < 1) {
    minUsed = 1;
  }
  maxUsed = 1;
  /* Both bounds widened once, outside the loop. In the C backend, left to the
   * compiler, only the first of the two is hoisted.
   */
  minPeriodReal = optInMinPeriod;
  maxPeriodReal = optInMaxPeriod;
  if (minPeriodReal < 1.0) {
    minPeriodReal = 1.0;
  }
  if (maxPeriodReal < 1.0) {
    maxPeriodReal = 1.0;
  }
  /* Equal bounds clamp every period to the same value, so the period array
   * is left unwritten: only the multi-period path may read it.
   */
  if (optInMinPeriod === optInMaxPeriod) {
    maxUsed = minUsed;
  } else {
    for (i = 0; i < outputSize; i += 1) {
      /* Clamp in the real domain, then narrow: C leaves an out-of-range
       * narrowing undefined. Each select keeps the input on the side where
       * its comparison is true, so a NaN takes the minimum.
       * Keep every statement a select: in Rust an if here keeps every
       * bounds check and mispredicts on a varying period series.
       */
      tempPeriod = inPeriods[startIdx + i];
      tempPeriod = (tempPeriod > minPeriodReal) ? tempPeriod : minPeriodReal;
      tempPeriod = (tempPeriod < maxPeriodReal) ? tempPeriod : maxPeriodReal;
      tempInt = (tempPeriod | 0);
      localPeriodArray[i] = tempInt;
      minUsed = (tempInt < minUsed) ? tempInt : minUsed;
      maxUsed = (tempInt > maxUsed) ? tempInt : maxUsed;
    }
  }
  /* Bound the bucket table before sizing it.
   *
   * Unreachable through the API: mavp.yaml's period range keeps the spread
   * below this bound. It is kept because it protects a
   * memory-safety property and this file is the source of truth for four
   * backends — without it the size expression below can overflow (signed
   * overflow in C, a wrapped negative in Java, a usize underflow panic in
   * Rust), and the four bodies would rest on each backend's prologue being
   * byte-for-byte equivalent, which nothing here states or checks. One
   * integer comparison per call is a cheap way not to depend on that.
   *
   * Written as a plain integer comparison on purpose — that is the only
   * construct that means the same thing in every backend. A (size_t) cast
   * would NOT help: this dialect's size_t parses to the generic index type
   * and renders back as int in both the C and the Java output (it is a
   * Rust-only annotation).
   *
   * If you delete this, delete the clamps and the comments together.
   */
  if (maxUsed < minUsed || maxUsed - minUsed > 100000) {
    mavp_localPeriodArray_slot = keepScratch(mavp_localPeriodArray_slot, localPeriodArray);
    return RetCode.BAD_PARAM;
  }
  if (minUsed === maxUsed) {
    /* Single distinct period: one MA pass, written straight into the
     * destination buffer. Nothing to group or copy.
     */
    const _xr0 = maPositional(startIdx, endIdx, inReal, minUsed, (optInMAType as MAType), localFinalArray, core);
    localBegIdx.value = _xr0.begIdx;
    localNbElement.value = _xr0.count;
  } else {
    localOutputArray = scratchF64(mavp_localOutputArray_slot, outputSize);
    mavp_localOutputArray_slot = null;
    sortedIdx = scratchI32(mavp_sortedIdx_slot, outputSize);
    mavp_sortedIdx_slot = null;
    bucketOfs = scratchI32(mavp_bucketOfs_slot, maxUsed - minUsed + 2);
    mavp_bucketOfs_slot = null;
    /* Counting sort: sortedIdx ends up holding the output indices ordered
     * by period, one contiguous ascending slice per distinct period, with
     * bucketOfs[p] the end of period p's slice.
     */
    for (curPeriod = minUsed; curPeriod <= maxUsed + 1; curPeriod += 1) {
      bucketOfs[curPeriod - minUsed] = 0;
    }
    for (i = 0; i < outputSize; i += 1) {
      /* Staged through tempInt, not indexed inline: the Rust backend only
       * coerces an int-array read to the index type when it is a DIRECT
       * operand, so bucketOfs[localPeriodArray[i]+1-minUsed] would mix
       * i32 with usize and fail to compile.
       */
      tempInt = localPeriodArray[i];
      bucketOfs[tempInt + 1 - minUsed] = bucketOfs[tempInt + 1 - minUsed] + 1;
    }
    for (curPeriod = minUsed; curPeriod <= maxUsed; curPeriod += 1) {
      bucketOfs[curPeriod + 1 - minUsed] = bucketOfs[curPeriod + 1 - minUsed] + bucketOfs[curPeriod - minUsed];
    }
    for (i = 0; i < outputSize; i += 1) {
      tempInt = localPeriodArray[i];
      sortedIdx[bucketOfs[tempInt - minUsed]] = i;
      bucketOfs[tempInt - minUsed] = bucketOfs[tempInt - minUsed] + 1;
    }
    /* One MA pass per period actually requested, ending at the last output
     * that uses it: outputs before that point cannot depend on later input
     * (every MA here fills forward), so the shorter range is bit-identical.
     * The pass must still START at startIdx: the window MAs (SMA, WMA,
     * TRIMA, HMA) slide a running accumulator seeded at startIdx-lookback,
     * so starting at the period's first use would change the rounding path
     * and break bit-identity, as would moving any recursive MA's warm-up.
     * The direct indexing of localOutputArray also relies on ma_lookback
     * being non-decreasing in the period, so the inner call never moves
     * its own start up. Both properties are pinned by the MAVP/GROUPING
     * regression test.
     */
    bucketStart = 0;
    for (curPeriod = minUsed; curPeriod <= maxUsed; curPeriod += 1) {
      bucketEnd = bucketOfs[curPeriod - minUsed];
      if (bucketEnd > bucketStart) {
        firstOccurrence = sortedIdx[bucketStart];
        lastOccurrence = sortedIdx[bucketEnd - 1];
        /* Calculation of the MA required. */
        const _xr1 = maPositional(startIdx, startIdx + lastOccurrence, inReal, curPeriod, (optInMAType as MAType), localOutputArray, core);
        localBegIdx.value = _xr1.begIdx;
        localNbElement.value = _xr1.count;
        if (lastOccurrence - firstOccurrence === bucketEnd - 1 - bucketStart) {
          /* The period's outputs form one contiguous run: block copy. */
          localFinalArray.set(localOutputArray.subarray(firstOccurrence, firstOccurrence + (bucketEnd - bucketStart)), firstOccurrence);
        } else {
          for (i = bucketStart; i < bucketEnd; i += 1) {
            tempInt = sortedIdx[i];
            localFinalArray[tempInt] = localOutputArray[tempInt];
          }
        }
      }
      bucketStart = bucketEnd;
    }
    mavp_localOutputArray_slot = keepScratch(mavp_localOutputArray_slot, localOutputArray);
    mavp_sortedIdx_slot = keepScratch(mavp_sortedIdx_slot, sortedIdx);
    mavp_bucketOfs_slot = keepScratch(mavp_bucketOfs_slot, bucketOfs);
  }
  if (!(localFinalArray === outReal)) {
    outReal.set(localFinalArray.subarray(0, outputSize), 0);
  }
  mavp_localPeriodArray_slot = keepScratch(mavp_localPeriodArray_slot, localPeriodArray);
  /* Done. Inform the caller of the success. */
  outBegIdx.value = startIdx;
  outNBElement.value = outputSize;
  return RetCode.SUCCESS;
}

/** @internal */
export function mavpPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  inPeriods: ArrayLike<number>,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MAVP', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MAVP', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInMinPeriod !== 'number' || (optInMinPeriod | 0) !== optInMinPeriod) {
    optInMinPeriod = requireInt32('MAVP', 'minPeriod', optInMinPeriod);
  }
  if (optInMinPeriod === 0) {
    optInMinPeriod = 0;
  }
  if (typeof optInMaxPeriod !== 'number' || (optInMaxPeriod | 0) !== optInMaxPeriod) {
    optInMaxPeriod = requireInt32('MAVP', 'maxPeriod', optInMaxPeriod);
  }
  if (optInMaxPeriod === 0) {
    optInMaxPeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('MAVP', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MAVP', startIdx, endIdx);
  }
  const guardLookback = mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAVP', PARAM_RANGES, optInMinPeriod, optInMaxPeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MAVP', 'real', inReal, guardInLen);
  }
  if (inPeriods == null || typeof inPeriods !== 'object' || !(inPeriods.length >= guardInLen) || !Number.isInteger(inPeriods.length)) {
    requireLength('MAVP', 'periods', inPeriods, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MAVP', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  const inPeriodsF64 = float64(inPeriods);
  let inRealBody = inRealF64;
  let inPeriodsBody = inPeriodsF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MAVP', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  if (outReal !== inPeriodsF64 && overlaps(outReal, inPeriodsF64)) {
    if (overlapsPartly(outReal, inPeriodsF64)) {
      throw sharedMemory('MAVP', 'outReal', 'periods');
    }
    inPeriodsBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = mavpImpl(core, startIdx, endIdx, inRealBody, inPeriodsBody, optInMinPeriod, optInMaxPeriod, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAVP', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Moving average whose period varies per bar, driven by a companion period series.
 * For each bar it computes an MA of the selected type over the (clamped) period
 * given by periods.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mavp](https://ta-lib.org/functions/mavp).
 *
 * **Notes**
 * - Fractional per-bar periods are truncated to whole numbers before being clamped
 *   to the minimum and maximum period.
 * - Period values of 1 perform no smoothing (the bar's output equals its input);
 *   the minimum allowed period is 1 since 0.6.5.
 * - `minPeriod` must not exceed `maxPeriod`; a larger minimum is rejected.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link mavpLookback} is a success with empty outputs.
 *
 * @param real - series to be averaged.
 * @param periods - per-bar desired MA period.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MavpOptions}.
 * @returns `begIdx` and the values; see {@link MavpResult}. Each output is a view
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
 * import { MAType, mavp } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 * const periods = new Float64Array(252); // one period per bar
 *
 * const { begIdx, values } = mavp(series, periods, {
 *   minPeriod: 2,
 *   maxPeriod: 30,
 *   maType: MAType.SMA,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`mama`](https://ta-lib.org/functions/mama)
 * @see [`t3`](https://ta-lib.org/functions/t3)
 */
export function mavp(real: ArrayLike<number>, periods: ArrayLike<number>, options?: MavpOptions): MavpResult {
  const o = mavpOptionsOf('MAVP', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MAVP', 'real', real);
    }
    if (periods == null || typeof periods !== 'object' || !(periods.length >= 1) || !Number.isInteger(periods.length)) {
      requireSeries('MAVP', 'periods', periods);
    }
  }
  let optInMinPeriod = orDefault(o.minPeriod, Core.INTEGER_DEFAULT);
  let optInMaxPeriod = orDefault(o.maxPeriod, Core.INTEGER_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MAVP', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const inPeriods = periods;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MAVP', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MAVP', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInMinPeriod !== 'number' || (optInMinPeriod | 0) !== optInMinPeriod) {
    optInMinPeriod = requireInt32('MAVP', 'minPeriod', optInMinPeriod);
  }
  if (optInMinPeriod === 0) {
    optInMinPeriod = 0;
  }
  if (typeof optInMaxPeriod !== 'number' || (optInMaxPeriod | 0) !== optInMaxPeriod) {
    optInMaxPeriod = requireInt32('MAVP', 'maxPeriod', optInMaxPeriod);
  }
  if (optInMaxPeriod === 0) {
    optInMaxPeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('MAVP', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MAVP', startIdx, endIdx);
  }
  const guardLookback = mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAVP', PARAM_RANGES, optInMinPeriod, optInMaxPeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MAVP', 'real', inReal, guardInLen);
  }
  if (inPeriods == null || typeof inPeriods !== 'object' || !(inPeriods.length >= guardInLen) || !Number.isInteger(inPeriods.length)) {
    requireLength('MAVP', 'periods', inPeriods, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MAVP', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  const inPeriodsSlot = Array.isArray(inPeriods) ? inputSlot(1, inPeriods, endIdx + 1) : null;
  const inPeriodsF64 = inPeriodsSlot === null ? float64(inPeriods) : inPeriodsSlot;
  if (inPeriodsSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inPeriodsSlot[i] = inPeriods[i];
    }
  }
  let inRealBody = inRealF64;
  let inPeriodsBody = inPeriodsF64;
  if (outRealArg !== undefined && inRealF64 === inReal && outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MAVP', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  if (outRealArg !== undefined && inPeriodsF64 === inPeriods && outReal !== inPeriodsF64 && overlaps(outReal, inPeriodsF64)) {
    if (overlapsPartly(outReal, inPeriodsF64)) {
      throw sharedMemory('MAVP', 'outReal', 'periods');
    }
    inPeriodsBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = mavpImpl(core, startIdx, endIdx, inRealBody, inPeriodsBody, optInMinPeriod, optInMaxPeriod, optInMAType, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  returnInput(1, inPeriodsSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAVP', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
