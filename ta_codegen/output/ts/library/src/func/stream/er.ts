// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, erLookbackPositional, erOptionsOf } from '../shared/er.ts';
import type { ErOptions, ErResult } from '../shared/er.ts';
import type { er } from '../batch/er.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ER stream: one value per closed bar, bit-identical to {@link er} over the
 * same series. Open it with {@link erOpen} or {@link erOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/er](https://ta-lib.org/functions/er).
 */
export class ErStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  nullRun: number = 0;
  /** @internal */
  sumROC1: number = 0;
  /** @internal */
  trailingValue: number = 0;
  /** @internal */
  lag1_inReal: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inReal: Float64Array = new Float64Array(1);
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
  static of(): ErStream {
    return new ErStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link er} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ER advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/value series (canonically
   *   close)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +erUpdateEvent(this, real);
    }
    const ring_trailingIdx_inReal = this.ring_trailingIdx_inReal;
    const tempReal2 = ring_trailingIdx_inReal[this.ringPos_trailingIdx];
    const periodROC = real - tempReal2;
    const abs = Math.abs;
    const term = abs(real - this.lag1_inReal);
    const sumROC1_ = this.sumROC1 - abs(this.trailingValue - tempReal2) + term;
    this.sumROC1 = sumROC1_;
    const nullRun = (this.nullRun + 1) & (+(!(term <= 0.0)) - 1);
    this.nullRun = nullRun;
    let answer = 0;
    if (nullRun >= this.optInTimePeriod) {
      this.nullRun = this.optInTimePeriod;
      this.sumROC1 = 0.0;
      answer = 1.0;
    } else if (sumROC1_ <= 0.0 || sumROC1_ <= periodROC) {
      answer = 1.0;
    } else {
      let tempReal = abs(periodROC / sumROC1_);
      if (tempReal > 1.0) {
        tempReal = 1.0;
      }
      answer = tempReal;
    }
    this.trailingValue = tempReal2;
    this.lag1_inReal = real;
    const ringPosL_trailingIdx = this.ringPos_trailingIdx;
    ring_trailingIdx_inReal[ringPosL_trailingIdx] = real;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - this.ringCap_trailingIdx) >> 31);
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/value series (canonically
   *   close)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ER peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let live = 0;
    let periodROC = 0;
    let tempReal = 0;
    let tempReal2 = 0;
    let cur_outReal = 0;
    let nullRun = sp.nullRun;
    let sumROC1 = sp.sumROC1;
    tempReal = inReal;
    tempReal2 = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
    periodROC = tempReal - tempReal2;
    /* Subtract-then-add, TA_SUM's own order. */
    sumROC1 -= Math.abs(sp.trailingValue - tempReal2);
    sumROC1 += Math.abs(tempReal - sp.lag1_inReal);
    /* Once a whole window of one-bar changes is exactly zero, the sum's
     * only content is rounding residue from the subtract/add carry --
     * purge it so the flat window is recognized exactly (kama.c #253).
     */
    live = +(!(Math.abs(tempReal - sp.lag1_inReal) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    if (nullRun >= sp.optInTimePeriod) {
      cur_outReal = 1.0;
    } else if (sumROC1 <= 0.0 || sumROC1 <= periodROC) {
      cur_outReal = 1.0;
    } else {
      tempReal = Math.abs(periodROC / sumROC1);
      if (tempReal > 1.0) {
        tempReal = 1.0;
      }
      cur_outReal = tempReal;
    }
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
  clone(): ErStream {
    const c = new ErStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.nullRun = this.nullRun;
    c.sumROC1 = this.sumROC1;
    c.trailingValue = this.trailingValue;
    c.lag1_inReal = this.lag1_inReal;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inReal = this.ring_trailingIdx_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function erUpdateEvent(sp: ErStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ER update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('ER update', 'real');
  }
  erStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function erStepImpl(sp: ErStream, inReal: number): void {
  const ring_trailingIdx_inReal = sp.ring_trailingIdx_inReal;
  const tempReal2 = ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
  const periodROC = inReal - tempReal2;
  const abs = Math.abs;
  const term = abs(inReal - sp.lag1_inReal);
  const sumROC1_ = sp.sumROC1 - abs(sp.trailingValue - tempReal2) + term;
  sp.sumROC1 = sumROC1_;
  const nullRun = (sp.nullRun + 1) & (+(!(term <= 0.0)) - 1);
  sp.nullRun = nullRun;
  if (nullRun >= sp.optInTimePeriod) {
    sp.nullRun = sp.optInTimePeriod;
    sp.sumROC1 = 0.0;
    sp.cur_outReal = 1.0;
  } else if (sumROC1_ <= 0.0 || sumROC1_ <= periodROC) {
    sp.cur_outReal = 1.0;
  } else {
    let tempReal = abs(periodROC / sumROC1_);
    if (tempReal > 1.0) {
      tempReal = 1.0;
    }
    sp.cur_outReal = tempReal;
  }
  sp.trailingValue = tempReal2;
  sp.lag1_inReal = inReal;
  const ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
  sp.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - sp.ringCap_trailingIdx) >> 31);
}

function erOpenImpl(
  sp: ErStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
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
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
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
    return RetCode.INSUFFICIENT_HISTORY;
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
    outReal[((0 * outStride) | 0)] = 1.0;
  } else {
    tempReal = Math.abs(periodROC / sumROC1);
    if (tempReal > 1.0) {
      tempReal = 1.0;
    }
    outReal[((0 * outStride) | 0)] = tempReal;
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
      outReal[((outIdx++ * outStride) | 0)] = 1.0;
    } else if (sumROC1 <= 0.0 || sumROC1 <= periodROC) {
      outReal[((outIdx++ * outStride) | 0)] = 1.0;
    } else {
      tempReal = Math.abs(periodROC / sumROC1);
      if (tempReal > 1.0) {
        tempReal = 1.0;
      }
      outReal[((outIdx++ * outStride) | 0)] = tempReal;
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
  const cap_trailingIdx = today - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.nullRun = nullRun;
  sp.sumROC1 = sumROC1;
  sp.trailingValue = trailingValue;
  sp.lag1_inReal = inReal[historyLen - 1];
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function erOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ErStream {
  const sp = ErStream.of();
  const retCode = erOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ER openAndFill', inReal.length, startIdx, erLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && erLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ER openAndFill', retCode);
}

/** @internal */
export function erOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): ErStream {
  const sp = ErStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = erOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ER open', inReal.length, startIdx, erLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && erLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ER open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ER open', retCode);
}

/** @internal */
export function erOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): ErStream {
  optInTimePeriod = requireInt32('ER open', 'timePeriod', optInTimePeriod);
  requireArgument('ER open', 'real', inReal);
  requireHistory('ER open', 'real', inReal.length);
  return erOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function erOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ErStream {
  optInTimePeriod = requireInt32('ER openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ER openAndFill', 'real', inReal);
  requireHistory('ER openAndFill', 'real', inReal.length);
  const guardLookback = erLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ER openAndFill', inReal.length, guardLookback);
  requireOutput('ER openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ER openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ER openAndFill', 'outReal', 'real');
  }
  return erOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ER stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link er} there.
 *
 * @param real - Warm-up history. Source price/value series (canonically close)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ErOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `erLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { erOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = erOpen(series, { timePeriod: 10 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function erOpen(real: ArrayLike<number>, options?: ErOptions): ErStream {
  const o = erOptionsOf('ER open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ER open', o.core);
  return erOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link erOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link er}.
 *
 * @param real - Warm-up history. Source price/value series (canonically close)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ErOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link er} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `erLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { erOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = erOpenAndFill(series, { timePeriod: 10 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function erOpenAndFill(real: ArrayLike<number>, options?: ErOptions): ErResult & { stream: ErStream } {
  const o = erOptionsOf('ER openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ER openAndFill', o.core);
  const capacity = fillCapacity(erLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = erOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
