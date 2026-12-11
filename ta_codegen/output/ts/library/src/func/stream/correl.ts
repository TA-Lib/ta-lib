// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, correlLookbackPositional, correlOptionsOf } from '../shared/correl.ts';
import type { CorrelOptions, CorrelResult } from '../shared/correl.ts';
import type { correl } from '../batch/correl.ts';

/**** Streaming API *****/

/**
 * A live CORREL stream: one value per closed bar, bit-identical to {@link correl}
 * over the same series. Open it with {@link correlOpen} or
 * {@link correlOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/correl](https://ta-lib.org/functions/correl).
 */
export class CorrelStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  sumXY: number = 0;
  /** @internal */
  sumX: number = 0;
  /** @internal */
  sumY: number = 0;
  /** @internal */
  sumX2: number = 0;
  /** @internal */
  sumY2: number = 0;
  /** @internal */
  shiftX: number = 0;
  /** @internal */
  shiftY: number = 0;
  /** @internal */
  peakX2: number = 0;
  /** @internal */
  peakY2: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  barsSinceReseed: number = 0;
  /** @internal */
  j: number = 0;
  /** @internal */
  today: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inReal0: Float64Array = new Float64Array(1);
  /** @internal */
  x_inReal1: Float64Array = new Float64Array(1);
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
  static of(core: Core): CorrelStream {
    return new CorrelStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link correl} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CORREL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real0 - The bar's `real0` value: First data series (X)
   * @param real1 - The bar's `real1` value: Second data series (Y)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real0: number, real1: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('CORREL update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real0) || !Number.isFinite(real1)) {
      throw nonFiniteBar('CORREL update', !Number.isFinite(real0) ? 'real0' : 'real1');
    }
    correlStepImpl(this, real0, real1);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real0 - The bar's `real0` value: First data series (X)
   * @param real1 - The bar's `real1` value: Second data series (Y)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real0: number, real1: number): number {
    if (!Number.isFinite(real0) || !Number.isFinite(real1)) {
      throw nonFiniteBar('CORREL peek', !Number.isFinite(real0) ? 'real0' : 'real1');
    }
    const sp = this;
    const inReal0 = real0;
    const inReal1 = real1;
    let x = 0;
    let y = 0;
    let ssX = 0;
    let ssY = 0;
    let spXY = 0;
    let tempReal = 0;
    let windowStart = 0;
    let barsSinceReseed = sp.barsSinceReseed;
    let cur_outReal = 0;
    let j = 0;
    let peakX2 = sp.peakX2;
    let peakY2 = sp.peakY2;
    let shiftX = sp.shiftX;
    let shiftY = sp.shiftY;
    let sumX = sp.sumX;
    let sumX2 = sp.sumX2;
    let sumXY = sp.sumXY;
    let sumY = sp.sumY;
    let sumY2 = sp.sumY2;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkVal1 = 0;
    pkSlot0 = sp.today & sp.xMask;
    pkVal0 = inReal0;
    pkVal1 = inReal1;
    /* Add the incoming value, measured against the shift. */
    x = (((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal0[sp.today & sp.xMask] : pkVal0) - shiftX;
    sumX += x;
    sumX2 += x * x;
    y = (((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal1[sp.today & sp.xMask] : pkVal1) - shiftY;
    sumXY += x * y;
    sumY += y;
    sumY2 += y * y;
    peakX2 = (sumX2 > peakX2) ? sumX2 : peakX2;
    peakY2 = (sumY2 > peakY2) ? sumY2 : peakY2;
    ssX = sumX2 - sumX * sumX * sp.invPeriod;
    ssY = sumY2 - sumY * sumY * sp.invPeriod;
    spXY = sumXY - sumX * sumY * sp.invPeriod;
    /* Rebuild with a fresh two-pass when either sum of squares has shrunk
     * below 1e-6 of the LARGEST one held since the last rebuild, or at least
     * every 32 windows. Measure against that peak, not the current sum: the
     * rounding the running sums carry scales with the peak, so once a series
     * settles back near its shift, or an outlier leaves the window, the
     * current sum holds nothing but that rounding. Each side keeps its own
     * peak: one peak shared by two series of different scale fires on every
     * bar. The collapse is seen on the first bar whose sums carry it, and the
     * rebuild recomputes that bar's output before it is written.
     *
     * The triggers watch ssX and ssY only, never spXY. A vanishing spXY is a
     * legitimate answer - two uncorrelated series - not a loss of digits, and
     * reseeding on it would rebuild the window on every bar of ordinary data.
     * This is where the analogy with TA_VAR stops: variance has one extracted
     * quantity and all of it is signal.
     *
     * Reading the window here is safe when outReal aliases an input: the
     * outputs written so far occupy [0, outIdx-1] while windowStart is
     * startIdx-lookbackTotal+outIdx, which is >= outIdx.
     */
    barsSinceReseed -= 1;
    if (ssX < 1e-6 * peakX2 || ssY < 1e-6 * peakY2 || barsSinceReseed <= 0) {
      windowStart = sp.today - sp.lookbackTotal;
      /* Both means in one pass over the window: the rebuild below is the
       * only O(period) work on this function's hot path, so it is walked
       * twice, not three times.
       */
      tempReal = 0.0;
      shiftY = 0.0;
      for (j = windowStart; j <= sp.today; j += 1) {
        tempReal += ((j & sp.xMask) !== pkSlot0) ? sp.x_inReal0[j & sp.xMask] : pkVal0;
        shiftY += ((j & sp.xMask) !== pkSlot0) ? sp.x_inReal1[j & sp.xMask] : pkVal1;
      }
      shiftX = tempReal * sp.invPeriod;
      shiftY = shiftY * sp.invPeriod;
      sumY2 = 0.0;
      sumX2 = sumY2;
      sumY = sumX2;
      sumX = sumY;
      sumXY = sumX;
      for (j = windowStart; j <= sp.today; j += 1) {
        x = (((j & sp.xMask) !== pkSlot0) ? sp.x_inReal0[j & sp.xMask] : pkVal0) - shiftX;
        sumX += x;
        sumX2 += x * x;
        y = (((j & sp.xMask) !== pkSlot0) ? sp.x_inReal1[j & sp.xMask] : pkVal1) - shiftY;
        sumXY += x * y;
        sumY += y;
        sumY2 += y * y;
      }
      ssX = sumX2 - sumX * sumX * sp.invPeriod;
      ssY = sumY2 - sumY * sumY * sp.invPeriod;
      spXY = sumXY - sumX * sumY * sp.invPeriod;
      /* A side flat to within the rounding of its own mean leaves its sum of
       * squares at that rounding, which would fire the trigger again on every
       * bar. Anchored on one of its own values it cannot, short of squares
       * that underflow. sumXY depends on both shifts, so all five sums are
       * redone.
       */
      if (ssX < 1e-6 * sumX2 || ssY < 1e-6 * sumY2) {
        if (ssX < 1e-6 * sumX2) {
          shiftX = ((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal0[sp.today & sp.xMask] : pkVal0;
        }
        if (ssY < 1e-6 * sumY2) {
          shiftY = ((sp.today & sp.xMask) !== pkSlot0) ? sp.x_inReal1[sp.today & sp.xMask] : pkVal1;
        }
        sumY2 = 0.0;
        sumX2 = sumY2;
        sumY = sumX2;
        sumX = sumY;
        sumXY = sumX;
        for (j = windowStart; j <= sp.today; j += 1) {
          x = (((j & sp.xMask) !== pkSlot0) ? sp.x_inReal0[j & sp.xMask] : pkVal0) - shiftX;
          sumX += x;
          sumX2 += x * x;
          y = (((j & sp.xMask) !== pkSlot0) ? sp.x_inReal1[j & sp.xMask] : pkVal1) - shiftY;
          sumXY += x * y;
          sumY += y;
          sumY2 += y * y;
        }
        ssX = sumX2 - sumX * sumX * sp.invPeriod;
        ssY = sumY2 - sumY * sumY * sp.invPeriod;
        spXY = sumXY - sumX * sumY * sp.invPeriod;
      }
      /* A sum of squares is non-negative by definition, but this one is
       * extracted as a difference, so its SIGN is not guaranteed on a window
       * sitting inside a flat stretch. Enforce the invariant HERE and not at
       * the divide: a negative ssX always reseeds on the same bar, because
       * the peak it is compared with is never negative, so the divide below
       * can rely on both being >= 0 and needs no sign test of its own.
       * CHANGING THE TRIGGERS MEANS RE-CHECKING THIS.
       */
      if (ssX < 0.0) {
        ssX = 0.0;
      }
      if (ssY < 0.0) {
        ssY = 0.0;
      }
    }
    /* Output the new coefficient.
     *
     * Each sum of squares is tested against its OWN scale, not the pair
     * against a fixed band. The product ssX*ssY carries the fourth power of
     * the window's spread, so an absolute threshold on it rejects a perfectly
     * well-defined correlation as soon as the data is small - and, worse,
     * lets a pair of NEGATIVE sums through, their signs cancelling into a
     * plausible-looking result of the wrong sign. Testing each factor
     * separately is what forecloses both.
     *
     * The literal is TA_EPSILON. This is deliberately NOT TA_IS_ZERO_SCALED,
     * whose fabs() would admit a LARGE NEGATIVE ssX -- exactly the operand
     * that must never reach the square root. A plain `>` rejects it, and it
     * is also the cheaper test: the two fabs() cost ~7% of this function's
     * runtime, and buy a wrong answer.
     *
     * sqrt(ssX*ssY) rather than sqrt(ssX)*sqrt(ssY): the guard has already
     * established both are positive, so the product needs no protection from
     * a negative operand, and the second square root is worth ~14% of this
     * function's runtime (measured, #395).
     *
     * The product is then tested on its own, because neither factor's test
     * implies it: at that fourth power it underflows to exactly 0.0 while ssX
     * and ssY are still ordinary normals (#395). A zero divisor there gives
     * NaN, which the clamp below does NOT catch -- NaN fails both comparisons
     * -- or an infinity the clamp rewrites into a perfect correlation. Exact,
     * not a band: an absolute band on the product is the #253 defect at a new
     * address. At the other end the product overflows to +Inf and the quotient
     * is 0.0, the degenerate answer anyway.
     */
    if (ssX > 1e-14 * sumX2 && ssY > 1e-14 * sumY2 && ssX * ssY > 0.0) {
      tempReal = spXY / Math.sqrt(ssX * ssY);
      /* A correlation coefficient cannot leave [-1,1]; rounding in the
       * three sums can still put it a few ulp outside.
       */
      if (tempReal > 1.0) {
        tempReal = 1.0;
      } else if (tempReal < -1.0) {
        tempReal = -1.0;
      }
      cur_outReal = tempReal;
    } else {
      cur_outReal = 0.0;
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
  clone(): CorrelStream {
    const c = new CorrelStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.sumXY = this.sumXY;
    c.sumX = this.sumX;
    c.sumY = this.sumY;
    c.sumX2 = this.sumX2;
    c.sumY2 = this.sumY2;
    c.shiftX = this.shiftX;
    c.shiftY = this.shiftY;
    c.peakX2 = this.peakX2;
    c.peakY2 = this.peakY2;
    c.invPeriod = this.invPeriod;
    c.lookbackTotal = this.lookbackTotal;
    c.trailingIdx = this.trailingIdx;
    c.barsSinceReseed = this.barsSinceReseed;
    c.j = this.j;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inReal0 = this.x_inReal0.slice();
    c.x_inReal1 = this.x_inReal1.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function correlStepImpl(sp: CorrelStream, inReal0: number, inReal1: number): void {
  let x = 0;
  let y = 0;
  let trailingX = 0;
  let trailingY = 0;
  let ssX = 0;
  let ssY = 0;
  let spXY = 0;
  let tempReal = 0;
  let windowStart = 0;
  sp.x_inReal0[sp.today & sp.xMask] = inReal0;
  sp.x_inReal1[sp.today & sp.xMask] = inReal1;
  /* Add the incoming value, measured against the shift. */
  x = sp.x_inReal0[sp.today & sp.xMask] - sp.shiftX;
  sp.sumX += x;
  sp.sumX2 += x * x;
  y = sp.x_inReal1[sp.today & sp.xMask] - sp.shiftY;
  sp.sumXY += x * y;
  sp.sumY += y;
  sp.sumY2 += y * y;
  sp.peakX2 = (sp.sumX2 > sp.peakX2) ? sp.sumX2 : sp.peakX2;
  sp.peakY2 = (sp.sumY2 > sp.peakY2) ? sp.sumY2 : sp.peakY2;
  ssX = sp.sumX2 - sp.sumX * sp.sumX * sp.invPeriod;
  ssY = sp.sumY2 - sp.sumY * sp.sumY * sp.invPeriod;
  spXY = sp.sumXY - sp.sumX * sp.sumY * sp.invPeriod;
  /* Rebuild with a fresh two-pass when either sum of squares has shrunk
   * below 1e-6 of the LARGEST one held since the last rebuild, or at least
   * every 32 windows. Measure against that peak, not the current sum: the
   * rounding the running sums carry scales with the peak, so once a series
   * settles back near its shift, or an outlier leaves the window, the
   * current sum holds nothing but that rounding. Each side keeps its own
   * peak: one peak shared by two series of different scale fires on every
   * bar. The collapse is seen on the first bar whose sums carry it, and the
   * rebuild recomputes that bar's output before it is written.
   *
   * The triggers watch ssX and ssY only, never spXY. A vanishing spXY is a
   * legitimate answer - two uncorrelated series - not a loss of digits, and
   * reseeding on it would rebuild the window on every bar of ordinary data.
   * This is where the analogy with TA_VAR stops: variance has one extracted
   * quantity and all of it is signal.
   *
   * Reading the window here is safe when outReal aliases an input: the
   * outputs written so far occupy [0, outIdx-1] while windowStart is
   * startIdx-lookbackTotal+outIdx, which is >= outIdx.
   */
  sp.barsSinceReseed -= 1;
  if (ssX < 1e-6 * sp.peakX2 || ssY < 1e-6 * sp.peakY2 || sp.barsSinceReseed <= 0) {
    sp.barsSinceReseed = ((32 * sp.optInTimePeriod) | 0);
    windowStart = sp.today - sp.lookbackTotal;
    /* Both means in one pass over the window: the rebuild below is the
     * only O(period) work on this function's hot path, so it is walked
     * twice, not three times.
     */
    tempReal = 0.0;
    sp.shiftY = 0.0;
    for (sp.j = windowStart; sp.j <= sp.today; sp.j += 1) {
      tempReal += sp.x_inReal0[sp.j & sp.xMask];
      sp.shiftY += sp.x_inReal1[sp.j & sp.xMask];
    }
    sp.shiftX = tempReal * sp.invPeriod;
    sp.shiftY = sp.shiftY * sp.invPeriod;
    sp.sumY2 = 0.0;
    sp.sumX2 = sp.sumY2;
    sp.sumY = sp.sumX2;
    sp.sumX = sp.sumY;
    sp.sumXY = sp.sumX;
    for (sp.j = windowStart; sp.j <= sp.today; sp.j += 1) {
      x = sp.x_inReal0[sp.j & sp.xMask] - sp.shiftX;
      sp.sumX += x;
      sp.sumX2 += x * x;
      y = sp.x_inReal1[sp.j & sp.xMask] - sp.shiftY;
      sp.sumXY += x * y;
      sp.sumY += y;
      sp.sumY2 += y * y;
    }
    ssX = sp.sumX2 - sp.sumX * sp.sumX * sp.invPeriod;
    ssY = sp.sumY2 - sp.sumY * sp.sumY * sp.invPeriod;
    spXY = sp.sumXY - sp.sumX * sp.sumY * sp.invPeriod;
    /* A side flat to within the rounding of its own mean leaves its sum of
     * squares at that rounding, which would fire the trigger again on every
     * bar. Anchored on one of its own values it cannot, short of squares
     * that underflow. sumXY depends on both shifts, so all five sums are
     * redone.
     */
    if (ssX < 1e-6 * sp.sumX2 || ssY < 1e-6 * sp.sumY2) {
      if (ssX < 1e-6 * sp.sumX2) {
        sp.shiftX = sp.x_inReal0[sp.today & sp.xMask];
      }
      if (ssY < 1e-6 * sp.sumY2) {
        sp.shiftY = sp.x_inReal1[sp.today & sp.xMask];
      }
      sp.sumY2 = 0.0;
      sp.sumX2 = sp.sumY2;
      sp.sumY = sp.sumX2;
      sp.sumX = sp.sumY;
      sp.sumXY = sp.sumX;
      for (sp.j = windowStart; sp.j <= sp.today; sp.j += 1) {
        x = sp.x_inReal0[sp.j & sp.xMask] - sp.shiftX;
        sp.sumX += x;
        sp.sumX2 += x * x;
        y = sp.x_inReal1[sp.j & sp.xMask] - sp.shiftY;
        sp.sumXY += x * y;
        sp.sumY += y;
        sp.sumY2 += y * y;
      }
      ssX = sp.sumX2 - sp.sumX * sp.sumX * sp.invPeriod;
      ssY = sp.sumY2 - sp.sumY * sp.sumY * sp.invPeriod;
      spXY = sp.sumXY - sp.sumX * sp.sumY * sp.invPeriod;
    }
    sp.peakX2 = sp.sumX2;
    sp.peakY2 = sp.sumY2;
    /* A sum of squares is non-negative by definition, but this one is
     * extracted as a difference, so its SIGN is not guaranteed on a window
     * sitting inside a flat stretch. Enforce the invariant HERE and not at
     * the divide: a negative ssX always reseeds on the same bar, because
     * the peak it is compared with is never negative, so the divide below
     * can rely on both being >= 0 and needs no sign test of its own.
     * CHANGING THE TRIGGERS MEANS RE-CHECKING THIS.
     */
    if (ssX < 0.0) {
      ssX = 0.0;
    }
    if (ssY < 0.0) {
      ssY = 0.0;
    }
  }
  /* Save the trailing values before writing the output, since the input
   * and output might be the same array.
   */
  trailingX = sp.x_inReal0[sp.trailingIdx & sp.xMask] - sp.shiftX;
  trailingY = sp.x_inReal1[sp.trailingIdx & sp.xMask] - sp.shiftY;
  sp.trailingIdx += 1;
  /* Output the new coefficient.
   *
   * Each sum of squares is tested against its OWN scale, not the pair
   * against a fixed band. The product ssX*ssY carries the fourth power of
   * the window's spread, so an absolute threshold on it rejects a perfectly
   * well-defined correlation as soon as the data is small - and, worse,
   * lets a pair of NEGATIVE sums through, their signs cancelling into a
   * plausible-looking result of the wrong sign. Testing each factor
   * separately is what forecloses both.
   *
   * The literal is TA_EPSILON. This is deliberately NOT TA_IS_ZERO_SCALED,
   * whose fabs() would admit a LARGE NEGATIVE ssX -- exactly the operand
   * that must never reach the square root. A plain `>` rejects it, and it
   * is also the cheaper test: the two fabs() cost ~7% of this function's
   * runtime, and buy a wrong answer.
   *
   * sqrt(ssX*ssY) rather than sqrt(ssX)*sqrt(ssY): the guard has already
   * established both are positive, so the product needs no protection from
   * a negative operand, and the second square root is worth ~14% of this
   * function's runtime (measured, #395).
   *
   * The product is then tested on its own, because neither factor's test
   * implies it: at that fourth power it underflows to exactly 0.0 while ssX
   * and ssY are still ordinary normals (#395). A zero divisor there gives
   * NaN, which the clamp below does NOT catch -- NaN fails both comparisons
   * -- or an infinity the clamp rewrites into a perfect correlation. Exact,
   * not a band: an absolute band on the product is the #253 defect at a new
   * address. At the other end the product overflows to +Inf and the quotient
   * is 0.0, the degenerate answer anyway.
   */
  if (ssX > 1e-14 * sp.sumX2 && ssY > 1e-14 * sp.sumY2 && ssX * ssY > 0.0) {
    tempReal = spXY / Math.sqrt(ssX * ssY);
    /* A correlation coefficient cannot leave [-1,1]; rounding in the
     * three sums can still put it a few ulp outside.
     */
    if (tempReal > 1.0) {
      tempReal = 1.0;
    } else if (tempReal < -1.0) {
      tempReal = -1.0;
    }
    sp.cur_outReal = tempReal;
  } else {
    sp.cur_outReal = 0.0;
  }
  /* Remove the trailing values (prepares the next window). */
  sp.sumX -= trailingX;
  sp.sumX2 -= trailingX * trailingX;
  sp.sumXY -= trailingX * trailingY;
  sp.sumY -= trailingY;
  sp.sumY2 -= trailingY * trailingY;
  sp.today += 1;
}

function correlOpenImpl(
  sp: CorrelStream,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let sumXY = 0;
  let sumX = 0;
  let sumY = 0;
  let sumX2 = 0;
  let sumY2 = 0;
  let x = 0;
  let y = 0;
  let trailingX = 0;
  let trailingY = 0;
  let shiftX = 0;
  let shiftY = 0;
  let ssX = 0;
  let ssY = 0;
  let spXY = 0;
  let peakX2 = 0;
  let peakY2 = 0;
  let tempReal = 0;
  let invPeriod = 0;
  let lookbackTotal = 0;
  let today = 0;
  let trailingIdx = 0;
  let outIdx = 0;
  let j = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  const historyLen = inReal0.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inReal1.length !== inReal0.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Move up the start index if there is not
   * enough initial data.
   */
  /* One reciprocal instead of three divisions per bar, as TA_VAR does. The
   * extra rounding it costs is invisible next to what the shift recovers, and
   * it is what keeps this form cheaper than the one it replaces.
   */
  invPeriod = 1.0 / optInTimePeriod;
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  trailingIdx = startIdx - lookbackTotal;
  /* Measure both series against a shift near the window, exactly as TA_VAR
   * does (#118). The running sums then hold deviations rather than raw levels,
   * so ssX = sumX2-(sumX*sumX)*invPeriod is no longer a difference of two
   * ~period*mean^2 quantities. Without this the extracted sum of squares keeps
   * only the digits that survive that subtraction: at a $100 price level with a
   * 1e-5 spread that is three of them, and the correlation of two perfectly
   * correlated series came back as 0, as -1, or as -1.73 (#242).
   *
   * Anchor on the first window value here; a rebuild anchors on the window
   * mean instead (or on a window value when the mean leaves the window
   * flat), which is better centred but costs a pass this one cannot afford
   * before the sums exist.
   */
  shiftX = inReal0[trailingIdx];
  shiftY = inReal1[trailingIdx];
  /* Calculate the initial values (the window less its last bar). */
  sumY2 = 0.0;
  sumX2 = sumY2;
  sumY = sumX2;
  sumX = sumY;
  sumXY = sumX;
  for (j = trailingIdx; j < startIdx; j += 1) {
    x = inReal0[j] - shiftX;
    sumX += x;
    sumX2 += x * x;
    y = inReal1[j] - shiftY;
    sumXY += x * y;
    sumY += y;
    sumY2 += y * y;
  }
  today = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakX2 = sumX2;
  peakY2 = sumY2;
  do {
    /* Add the incoming value, measured against the shift. */
    x = inReal0[today] - shiftX;
    sumX += x;
    sumX2 += x * x;
    y = inReal1[today] - shiftY;
    sumXY += x * y;
    sumY += y;
    sumY2 += y * y;
    peakX2 = (sumX2 > peakX2) ? sumX2 : peakX2;
    peakY2 = (sumY2 > peakY2) ? sumY2 : peakY2;
    ssX = sumX2 - sumX * sumX * invPeriod;
    ssY = sumY2 - sumY * sumY * invPeriod;
    spXY = sumXY - sumX * sumY * invPeriod;
    /* Rebuild with a fresh two-pass when either sum of squares has shrunk
     * below 1e-6 of the LARGEST one held since the last rebuild, or at least
     * every 32 windows. Measure against that peak, not the current sum: the
     * rounding the running sums carry scales with the peak, so once a series
     * settles back near its shift, or an outlier leaves the window, the
     * current sum holds nothing but that rounding. Each side keeps its own
     * peak: one peak shared by two series of different scale fires on every
     * bar. The collapse is seen on the first bar whose sums carry it, and the
     * rebuild recomputes that bar's output before it is written.
     *
     * The triggers watch ssX and ssY only, never spXY. A vanishing spXY is a
     * legitimate answer - two uncorrelated series - not a loss of digits, and
     * reseeding on it would rebuild the window on every bar of ordinary data.
     * This is where the analogy with TA_VAR stops: variance has one extracted
     * quantity and all of it is signal.
     *
     * Reading the window here is safe when outReal aliases an input: the
     * outputs written so far occupy [0, outIdx-1] while windowStart is
     * startIdx-lookbackTotal+outIdx, which is >= outIdx.
     */
    barsSinceReseed -= 1;
    if (ssX < 1e-6 * peakX2 || ssY < 1e-6 * peakY2 || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = today - lookbackTotal;
      /* Both means in one pass over the window: the rebuild below is the
       * only O(period) work on this function's hot path, so it is walked
       * twice, not three times.
       */
      tempReal = 0.0;
      shiftY = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal += inReal0[j];
        shiftY += inReal1[j];
      }
      shiftX = tempReal * invPeriod;
      shiftY = shiftY * invPeriod;
      sumY2 = 0.0;
      sumX2 = sumY2;
      sumY = sumX2;
      sumX = sumY;
      sumXY = sumX;
      for (j = windowStart; j <= today; j += 1) {
        x = inReal0[j] - shiftX;
        sumX += x;
        sumX2 += x * x;
        y = inReal1[j] - shiftY;
        sumXY += x * y;
        sumY += y;
        sumY2 += y * y;
      }
      ssX = sumX2 - sumX * sumX * invPeriod;
      ssY = sumY2 - sumY * sumY * invPeriod;
      spXY = sumXY - sumX * sumY * invPeriod;
      /* A side flat to within the rounding of its own mean leaves its sum of
       * squares at that rounding, which would fire the trigger again on every
       * bar. Anchored on one of its own values it cannot, short of squares
       * that underflow. sumXY depends on both shifts, so all five sums are
       * redone.
       */
      if (ssX < 1e-6 * sumX2 || ssY < 1e-6 * sumY2) {
        if (ssX < 1e-6 * sumX2) {
          shiftX = inReal0[today];
        }
        if (ssY < 1e-6 * sumY2) {
          shiftY = inReal1[today];
        }
        sumY2 = 0.0;
        sumX2 = sumY2;
        sumY = sumX2;
        sumX = sumY;
        sumXY = sumX;
        for (j = windowStart; j <= today; j += 1) {
          x = inReal0[j] - shiftX;
          sumX += x;
          sumX2 += x * x;
          y = inReal1[j] - shiftY;
          sumXY += x * y;
          sumY += y;
          sumY2 += y * y;
        }
        ssX = sumX2 - sumX * sumX * invPeriod;
        ssY = sumY2 - sumY * sumY * invPeriod;
        spXY = sumXY - sumX * sumY * invPeriod;
      }
      peakX2 = sumX2;
      peakY2 = sumY2;
      /* A sum of squares is non-negative by definition, but this one is
       * extracted as a difference, so its SIGN is not guaranteed on a window
       * sitting inside a flat stretch. Enforce the invariant HERE and not at
       * the divide: a negative ssX always reseeds on the same bar, because
       * the peak it is compared with is never negative, so the divide below
       * can rely on both being >= 0 and needs no sign test of its own.
       * CHANGING THE TRIGGERS MEANS RE-CHECKING THIS.
       */
      if (ssX < 0.0) {
        ssX = 0.0;
      }
      if (ssY < 0.0) {
        ssY = 0.0;
      }
    }
    /* Save the trailing values before writing the output, since the input
     * and output might be the same array.
     */
    trailingX = inReal0[trailingIdx] - shiftX;
    trailingY = inReal1[trailingIdx] - shiftY;
    trailingIdx += 1;
    /* Output the new coefficient.
     *
     * Each sum of squares is tested against its OWN scale, not the pair
     * against a fixed band. The product ssX*ssY carries the fourth power of
     * the window's spread, so an absolute threshold on it rejects a perfectly
     * well-defined correlation as soon as the data is small - and, worse,
     * lets a pair of NEGATIVE sums through, their signs cancelling into a
     * plausible-looking result of the wrong sign. Testing each factor
     * separately is what forecloses both.
     *
     * The literal is TA_EPSILON. This is deliberately NOT TA_IS_ZERO_SCALED,
     * whose fabs() would admit a LARGE NEGATIVE ssX -- exactly the operand
     * that must never reach the square root. A plain `>` rejects it, and it
     * is also the cheaper test: the two fabs() cost ~7% of this function's
     * runtime, and buy a wrong answer.
     *
     * sqrt(ssX*ssY) rather than sqrt(ssX)*sqrt(ssY): the guard has already
     * established both are positive, so the product needs no protection from
     * a negative operand, and the second square root is worth ~14% of this
     * function's runtime (measured, #395).
     *
     * The product is then tested on its own, because neither factor's test
     * implies it: at that fourth power it underflows to exactly 0.0 while ssX
     * and ssY are still ordinary normals (#395). A zero divisor there gives
     * NaN, which the clamp below does NOT catch -- NaN fails both comparisons
     * -- or an infinity the clamp rewrites into a perfect correlation. Exact,
     * not a band: an absolute band on the product is the #253 defect at a new
     * address. At the other end the product overflows to +Inf and the quotient
     * is 0.0, the degenerate answer anyway.
     */
    if (ssX > 1e-14 * sumX2 && ssY > 1e-14 * sumY2 && ssX * ssY > 0.0) {
      tempReal = spXY / Math.sqrt(ssX * ssY);
      /* A correlation coefficient cannot leave [-1,1]; rounding in the
       * three sums can still put it a few ulp outside.
       */
      if (tempReal > 1.0) {
        tempReal = 1.0;
      } else if (tempReal < -1.0) {
        tempReal = -1.0;
      }
      outReal[((outIdx++ * outStride) | 0)] = tempReal;
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
    /* Remove the trailing values (prepares the next window). */
    sumX -= trailingX;
    sumX2 -= trailingX * trailingX;
    sumXY -= trailingX * trailingY;
    sumY -= trailingY;
    sumY2 -= trailingY * trailingY;
    today += 1;
  } while (today <= endIdx);
  outNBElement.value = outIdx;
  const capX = today - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inReal0 = new Float64Array(physX);
  const capX_inReal1 = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inReal0[fillJ & (physX - 1)] = inReal0[fillJ];
    capX_inReal1[fillJ & (physX - 1)] = inReal1[fillJ];
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.sumXY = sumXY;
  sp.sumX = sumX;
  sp.sumY = sumY;
  sp.sumX2 = sumX2;
  sp.sumY2 = sumY2;
  sp.shiftX = shiftX;
  sp.shiftY = shiftY;
  sp.peakX2 = peakX2;
  sp.peakY2 = peakY2;
  sp.invPeriod = invPeriod;
  sp.lookbackTotal = lookbackTotal;
  sp.trailingIdx = trailingIdx;
  sp.barsSinceReseed = barsSinceReseed;
  sp.j = j;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inReal0 = capX_inReal0;
  sp.x_inReal1 = capX_inReal1;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function correlOpenAndFillInternal(
  core: Core,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): CorrelStream {
  const sp = CorrelStream.of(core);
  const retCode = correlOpenImpl(sp, inReal0, inReal1, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CORREL openAndFill', inReal0.length, startIdx, correlLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && correlLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CORREL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CORREL openAndFill', retCode);
}

/** @internal */
export function correlOpenInternal(
  core: Core,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): CorrelStream {
  const sp = CorrelStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = correlOpenImpl(sp, inReal0, inReal1, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CORREL open', inReal0.length, startIdx, correlLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && correlLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CORREL open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CORREL open', retCode);
}

/** @internal */
export function correlOpenPositional(
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): CorrelStream {
  optInTimePeriod = requireInt32('CORREL open', 'timePeriod', optInTimePeriod);
  requireArgument('CORREL open', 'real0', inReal0);
  requireHistory('CORREL open', 'real0', inReal0.length);
  requireArgument('CORREL open', 'real1', inReal1);
  requireHistoryLength('CORREL open', 'real1', inReal1.length, inReal0.length);
  return correlOpenInternal(core, float64(inReal0), float64(inReal1), 0, optInTimePeriod);
}

/** @internal */
export function correlOpenAndFillPositional(
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): CorrelStream {
  optInTimePeriod = requireInt32('CORREL openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('CORREL openAndFill', 'real0', inReal0);
  requireHistory('CORREL openAndFill', 'real0', inReal0.length);
  requireArgument('CORREL openAndFill', 'real1', inReal1);
  const guardLookback = correlLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CORREL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('CORREL openAndFill', inReal0.length, guardLookback);
  requireHistoryLength('CORREL openAndFill', 'real1', inReal1.length, inReal0.length);
  requireOutput('CORREL openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inReal0F64 = float64(inReal0);
  const inReal1F64 = float64(inReal1);
  if (outReal.buffer === inReal0F64.buffer && outReal.byteOffset === inReal0F64.byteOffset) {
    throw sharedMemory('CORREL openAndFill', 'outReal', 'real0');
  }
  if (outReal.buffer === inReal1F64.buffer && outReal.byteOffset === inReal1F64.byteOffset) {
    throw sharedMemory('CORREL openAndFill', 'outReal', 'real1');
  }
  if (guardOutLen > 0 && overlaps(outReal, inReal0F64)) {
    throw sharedMemory('CORREL openAndFill', 'outReal', 'real0');
  }
  if (guardOutLen > 0 && overlaps(outReal, inReal1F64)) {
    throw sharedMemory('CORREL openAndFill', 'outReal', 'real1');
  }
  return correlOpenAndFillInternal(core, inReal0F64, inReal1F64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live CORREL stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link correl} there.
 *
 * @param real0 - Warm-up history. First data series (X)
 * @param real1 - Warm-up history. Second data series (Y)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CorrelOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `correlLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { correlOpen } from 'ta-lib';
 *
 * const series0 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const series1 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 7) % 40 - 20) * ((i + 7) % 40 - 20) / 20.0);
 * const stream = correlOpen(series0, series1, { timePeriod: 30 });
 * const peeked = stream.peek(100.9, 101.3); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 101.3); // the bar closes
 * ```
 */
export function correlOpen(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: CorrelOptions): CorrelStream {
  const o = correlOptionsOf('CORREL open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CORREL open', o.core);
  return correlOpenPositional(real0, real1, optInTimePeriod, core);
}

/**
 * {@link correlOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link correl}.
 *
 * @param real0 - Warm-up history. First data series (X)
 * @param real1 - Warm-up history. Second data series (Y)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CorrelOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link correl} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `correlLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { correlOpenAndFill } from 'ta-lib';
 *
 * const series0 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const series1 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 7) % 40 - 20) * ((i + 7) % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = correlOpenAndFill(series0, series1, {
 *   timePeriod: 30,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function correlOpenAndFill(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: CorrelOptions): CorrelResult & { stream: CorrelStream } {
  const o = correlOptionsOf('CORREL openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CORREL openAndFill', o.core);
  const capacity = fillCapacity(correlLookbackPositional(optInTimePeriod, core), real0, real1);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = correlOpenAndFillPositional(real0, real1, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
