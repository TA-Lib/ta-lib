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
 *  090626 KL     First version (issue #350).
 *  102326 MF,CC  #554 branch-free zero run, rare reset.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, erLookbackPositional, erOptionsOf } from '../shared/er.ts';
import type { ErOptions, ErResult, erLookback } from '../shared/er.ts';

/** @internal */
export function erImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let nullRun = 0;
  let live = 0;
  let sumROC1 = 0;
  let periodROC = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let trailingValue = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Kaufman Efficiency Ratio (Perry J. Kaufman, Smarter Trading, 1995):
   * net directional movement over the period divided by the total path
   * travelled,
   *
   *   ER[t] = |c[t] - c[t-P]| / SUM(k = t-P+1 .. t) |c[k] - c[k-1]|
   *
   * The ratio is in [0,1] in exact arithmetic, but sumROC1 drifts, so the
   * clamp to 1.0 is what makes the declared range a bound rather than a
   * hope -- and in kama.c what keeps its recurrence a convex combination.
   *
   * This is a lift of TA_KAMA's inner efficiency ratio (kama.c) so the
   * two stay bit-identical -- the KAMA-reconstruction differential in
   * test_composite2.c exists to keep it that way. Three more guards are
   * load-bearing and shared with kama.c:
   *
   *   - `sumROC1 <= periodROC` pins the ratio to exactly 1.0 where FP
   *     would give 1.0000000000000002, on up-moves. It compares against
   *     the SIGNED numerator, so it is false for every down move: it
   *     bounds nothing on its own, which is what the clamp is for.
   *   - a genuinely flat window is recognized by COUNTING exactly-zero
   *     one-bar changes (nullRun >= P forces sumROC1 to 0.0, purging the
   *     running sum's rounding residue, and the ratio to 1.0) -- never
   *     NaN (#112). This is kama.c's #253 form; the
   *     absolute TA_IS_ZERO band it replaced fails the QUOTE-UNIT/SCALE
   *     gate (ER is homogeneous of degree 0, and a fixed 1e-14 met a
   *     price-carrying sum).
   *
   * The third is the denominator test (#385): a subtract-then-add sum can
   * reach 0.0, or below it, on a window that is not flat. The clamp
   * subsumes it numerically, so it is held by the structural sweep over
   * divisors, not by any value test.
   *
   * The subtract-then-add update order matches TA_SUM's recurrence,
   * which is what makes the composite differential bit-exact. The
   * trailing value is cached one iteration ahead, which is what keeps
   * outReal == inReal aliasing safe.
   */
  lookbackTotal = erLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Prime the path sum over the optInTimePeriod one-bar changes ending
   * at the first output bar's predecessor.
   */
  sumROC1 = 0.0;
  nullRun = 0;
  today = startIdx - lookbackTotal;
  trailingIdx = today;
  i = optInTimePeriod;
  while (i-- > 0) {
    tempReal = inReal[today++];
    tempReal -= inReal[today];
    sumROC1 += Math.abs(tempReal);
    live = +(!(Math.abs(tempReal) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
  }
  /* First output: today == startIdx. */
  tempReal = inReal[today];
  tempReal2 = inReal[trailingIdx++];
  periodROC = tempReal - tempReal2;
  trailingValue = tempReal2;
  /* A fully flat priming window sums to an exact 0.0 (no residue yet), so
   * `0 <= 0` already answers 1.0 here without the nullRun purge. The
   * denominator test below is unreachable at this site -- a priming sum only
   * ever has non-negative terms added to it -- and is written anyway so both
   * sites read as one rule.
   */
  if (sumROC1 <= 0.0 || sumROC1 <= periodROC) {
    outReal[0] = 1.0;
  } else {
    tempReal = Math.abs(periodROC / sumROC1);
    if (tempReal > 1.0) {
      tempReal = 1.0;
    }
    outReal[0] = tempReal;
  }
  outIdx = 1;
  today += 1;
  while (today <= endIdx) {
    tempReal = inReal[today];
    tempReal2 = inReal[trailingIdx++];
    periodROC = tempReal - tempReal2;
    /* Subtract-then-add, TA_SUM's own order. */
    sumROC1 -= Math.abs(trailingValue - tempReal2);
    sumROC1 += Math.abs(tempReal - inReal[today - 1]);
    /* Once a whole window of one-bar changes is exactly zero, the sum's
     * only content is rounding residue from the subtract/add carry --
     * purge it so the flat window is recognized exactly (kama.c #253).
     */
    live = +(!(Math.abs(tempReal - inReal[today - 1]) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    if (nullRun >= optInTimePeriod) {
      nullRun = optInTimePeriod;
      sumROC1 = 0.0;
      outReal[outIdx++] = 1.0;
    } else if (sumROC1 <= 0.0 || sumROC1 <= periodROC) {
      outReal[outIdx++] = 1.0;
    } else {
      tempReal = Math.abs(periodROC / sumROC1);
      if (tempReal > 1.0) {
        tempReal = 1.0;
      }
      outReal[outIdx++] = tempReal;
    }
    /* Save the trailing value: outReal may alias inReal, and the next
     * iteration's subtraction needs the ORIGINAL bar, not the slot the
     * write above may have clobbered.
     */
    trailingValue = tempReal2;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function erPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ER', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ER', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ER', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ER', startIdx, endIdx);
  }
  const guardLookback = erLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ER', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ER', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('ER', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = erImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ER', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * ER divides the absolute net change over a period by the total path travelled to
 * get there. Perry Kaufman introduced this noise measure in *Smarter Trading*
 * (1995), and it is also known as the Kaufman Efficiency Ratio or KER. A value of
 * 1.0 is a perfectly efficient (straight-line) move; values near 0 are churn. This
 * is exactly the efficiency ratio [`KAMA`](https://ta-lib.org/functions/kama)
 * computes internally to set its adaptive smoothing constant, exposed standalone
 * and kept bit-identical to it.
 *
 * Formula and more info at
 * [ta-lib.org/functions/er](https://ta-lib.org/functions/er).
 *
 * **Notes**
 * - First output at index `P` (`P` one-bar changes need `P+1` prices). No unstable
 *   period, not start-dependent.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link erLookback} is a success with empty outputs.
 *
 * @param real - Source price/value series (canonically close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link ErOptions}.
 * @returns `begIdx` and the values; see {@link ErResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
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
 * import { er } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = er(series, { timePeriod: 10 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`kama`](https://ta-lib.org/functions/kama)
 * @see [`mama`](https://ta-lib.org/functions/mama)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`vhf`](https://ta-lib.org/functions/vhf)
 */
export function er(real: ArrayLike<number>, options?: ErOptions): ErResult {
  const o = erOptionsOf('ER', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('ER', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ER', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ER', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ER', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ER', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ER', startIdx, endIdx);
  }
  const guardLookback = erLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ER', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ER', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ER', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = erImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ER', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
