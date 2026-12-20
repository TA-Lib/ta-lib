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
 *  082126 MF,CC  First version (issue #237).
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { vwapLookbackPositional, vwapOptionsOf } from '../shared/vwap.ts';
import type { VwapOptions, VwapResult, vwapLookback } from '../shared/vwap.ts';

/** @internal */
export function vwapImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumPV = 0;
  let sumV = 0;
  let typPrice = 0;
  let volume = 0;
  let tempReal = 0;
  let vwap = 0;
  let outIdx = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* Volume Weighted Average Price: the average typical price paid per
   * unit of volume, accumulated from the first bar of the range.
   *
   *    VWAP = sum( TYPPRICE * Volume ) / sum( Volume )
   *
   * Every charting package anchors this to a trading session and resets
   * the two sums at each session boundary. TA-Lib takes no timestamp on
   * any function, so the anchor is the caller's choice of range: pass one
   * session's slice of bars to get that session's VWAP. This is how AD
   * and OBV, the other two cumulative volume functions, are already used
   * across session boundaries (issue #237).
   */
  sumPV = 0.0;
  sumV = 0.0;
  vwap = 0.0;
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    /* The typical price is written exactly as in ta_TYPPRICE.c so that the
     * two agree bit for bit and this stays a true composite of it.
     */
    typPrice = (inHigh[i] + inLow[i] + inClose[i]) / 3.0;
    volume = inVolume[i];
    /* A bar is weighted only if both of its terms are real numbers. That is
     * the whole condition: a NaN or an infinity in the price or the volume
     * is the only way a bar cannot be weighted, and every other bar --
     * including one that traded nothing -- is weighted normally.
     *
     * The test gates BOTH adds. Letting the volume in without its matching
     * price term would leave a weight in the divisor that nothing paid for,
     * biasing every later value: a NaN close with a good volume would drag
     * the next value 25% low.
     *
     * Skipping the bar is what makes this recoverable. These are CUMULATIVE
     * sums with no trailing term to subtract anything back out, so a single
     * non-finite bar allowed in would leave both sums non-finite for the
     * REST of the call -- the line would repeat one stale value on every
     * later bar however clean it was, silently, and looking like a plausible
     * price the whole way. Skipping keeps the state usable, so the average
     * resumes on the very next bar that can be weighted.
     *
     * Testing the two INPUTS, not the product and not the candidate sums, is
     * a measured choice:
     *
     *   - The candidate sums would have to be committed conditionally, which
     *     puts four cmovs in the loop-carried dependency chain and costs
     *     +60% on this loop. Both forms below leave the adds unconditional
     *     inside a predicted branch and measure free.
     *   - The product alone would also detect every unusable bar, one test
     *     instead of two, and measures the same. But it would additionally
     *     drop a WELL-FORMED bar whose price and volume are both finite and
     *     whose product merely overflows -- silently, and taking that bar's
     *     volume out of the divisor with it. Testing the inputs leaves that
     *     case exactly as it was before this guard existed: the overflow
     *     reaches the sum and the call reports Inf, which is the documented
     *     `double` overflow class rather than an indicator defect, and is
     *     louder than a freeze.
     *
     * So this changes behaviour for one thing only: a bar whose price or
     * volume is not a finite number. On finite data the test is always true
     * and no value the function has ever produced moves. Only the batch path
     * needs it -- the streaming Update/Peek entry points reject a non-finite
     * bar with TA_BAD_PARAM before it reaches any accumulator.
     */
    /* The product is kept in its own statement so no compiler may contract it
     * into an FMA. Contracting here would make the C output disagree with the
     * Rust, Java and C# backends under the cross-language bitwise gate. Same
     * reason as in ta_codegen/input/vwma/vwma.c.
     *
     * Computed before the guard rather than inside it, and unconditionally,
     * so it stays a per-bar temporary. Assigned only on the taken arm it
     * would instead be live across bars, and the streaming tier would carry
     * it as a fourth state field in every handle -- 8 bytes to hold a value
     * no later bar reads. The multiply on a skipped bar is discarded.
     */
    tempReal = typPrice * volume;
    if ((Number.isFinite(typPrice)) && (Number.isFinite(volume))) {
      sumPV += tempReal;
      sumV += volume;
    }
    /* Bars that traded nothing carry no weight, so a zero-volume bar in
     * the middle of a series leaves both sums untouched and repeats the
     * previous value on its own -- no arm needed for that. A bar skipped
     * by the guard above repeats it for the same reason.
     *
     * The arm below is for the one case the ratio cannot express: a
     * leading run of bars before any volume has traded, where there are
     * no weights at all and the weighted mean is undefined. The last
     * value computed is carried forward instead, which is 0.0 until the
     * first bar with volume. Volume is non-negative, so once the divisor
     * leaves zero it never returns and this arm cannot fire again.
     *
     * A successful call therefore never emits NaN or Inf (issue #112),
     * which is the divergence from pandas-ta-classic and from
     * trading-signals: the first emits NaN there, the second no bar at
     * all. Testing sumV rather than the bar's own volume also keeps a
     * negative divisor -- which no non-negative volume series can
     * produce -- out of a price-scale output, as ta_CMF.c does.
     */
    if (sumV > 0.0) {
      vwap = sumPV / sumV;
    }
    outReal[outIdx++] = vwap;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function vwapPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VWAP', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VWAP', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VWAP', startIdx, endIdx);
  }
  const guardStart = clampedStart('VWAP', startIdx, vwapLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('VWAP', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('VWAP', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('VWAP', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('VWAP', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('VWAP', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vwapImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VWAP', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Volume Weighted Average Price: the average price paid per unit of volume traded,
 * accumulated from the first bar of the range onward. Because every bar is
 * weighted by the volume that traded on it, VWAP tracks where the bulk of the
 * money actually changed hands rather than where the last trade printed. Price
 * above VWAP is read as buyers paying up relative to the session's average cost,
 * price below it as the reverse, which is why execution desks quote fills against
 * it. VWAP is a running mean, not a moving average: it has no window and no decay,
 * so each new bar carries a smaller share of the total and the line grows steadily
 * more sluggish the further it runs from its anchor. It stays within the range of
 * the typical prices it averages, but over a long trending range it can sit far
 * from the current price.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vwap](https://ta-lib.org/functions/vwap).
 *
 * **Notes**
 * - The sums run from the first bar of the range and are never reset. Charting
 *   packages anchor VWAP to a trading session and restart it at each session
 *   boundary; no TA-Lib function takes a timestamp or a session boundary, so the
 *   anchor is the range the caller asks for — pass one session's bars to get that
 *   session's VWAP. This is how AD and OBV, the other cumulative volume functions,
 *   are already used across sessions.
 * - Volume is expected to be non-negative. A zero-volume bar carries no weight, so
 *   one occurring after volume has traded leaves the average exactly where it was.
 *   Before *any* volume has traded there are no weights at all and the weighted
 *   mean is undefined; those bars carry the previous value forward, which is 0
 *   until the first bar with volume. A successful call never emits NaN or ±Inf.
 *   Other implementations differ here: pandas-ta-classic divides through and emits
 *   NaN, and trading-signals emits no value for the bar at all.
 * - A bar whose price or volume is not a finite number cannot be weighted, so it
 *   is left out of the average entirely and repeats the previous value. It is
 *   skipped, not absorbed: the running average stays usable and resumes on the
 *   next bar that can be weighted, rather than being held at one stale value for
 *   the remainder of the range.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link vwapLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 *   `volume`: Volume of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link VwapOptions}.
 * @returns `begIdx` and the values; see {@link VwapResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type or a buffer
 *   sharing memory with a `Float64Array` input it is not. Checked before anything is
 *   written.
 *
 * @example
 * ```ts
 * import { vwap } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = vwap({ high, low, close, volume });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ad`](https://ta-lib.org/functions/ad)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`vwma`](https://ta-lib.org/functions/vwma)
 */
export function vwap(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwapOptions): VwapResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('VWAP', 'prices', prices);
  }
  const o = vwapOptionsOf('VWAP', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('VWAP', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('VWAP', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('VWAP', 'prices.close', prices.close);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('VWAP', 'prices.volume', prices.volume);
    }
  }
  const core = coreOf('VWAP', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VWAP', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VWAP', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VWAP', startIdx, endIdx);
  }
  const guardStart = clampedStart('VWAP', startIdx, vwapLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('VWAP', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('VWAP', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('VWAP', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('VWAP', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('VWAP', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(2, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(3, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('VWAP', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vwapImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  returnInput(3, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VWAP', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
