// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, betaLookbackPositional, betaOptionsOf } from '../shared/beta.ts';
import type { BetaOptions, BetaResult } from '../shared/beta.ts';
import type { beta } from '../batch/beta.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live BETA stream: one value per closed bar, bit-identical to {@link beta} over
 * the same series. Open it with {@link betaOpen} or {@link betaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/beta](https://ta-lib.org/functions/beta).
 */
export class BetaStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  S_xx: number = 0;
  /** @internal */
  S_xy: number = 0;
  /** @internal */
  S_x: number = 0;
  /** @internal */
  S_y: number = 0;
  /** @internal */
  last_price_x: number = 0;
  /** @internal */
  last_price_y: number = 0;
  /** @internal */
  shift_x: number = 0;
  /** @internal */
  shift_y: number = 0;
  /** @internal */
  leaving_xx: number = 0;
  /** @internal */
  leaving_yy: number = 0;
  /** @internal */
  S_yy: number = 0;
  /** @internal */
  barsSinceReseed: number = 0;
  /** @internal */
  n: number = 0;
  /** @internal */
  ret_Idx: number = 0;
  /** @internal */
  maxIdx_ret: number = 0;
  /** @internal */
  cb_ret_x: Float64Array = new Float64Array(1);
  /** @internal */
  cb_ret_y: Float64Array = new Float64Array(1);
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
  static of(): BetaStream {
    return new BetaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link beta} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('BETA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real0 - The bar's `real0` value: Series whose returns are the regression
   *   x (market/index)
   * @param real1 - The bar's `real1` value: Series whose returns are the regression
   *   y (security)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real0: number, real1: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(real0) || !isNumber(real1)) {
      return +betaUpdateEvent(this, real0, real1);
    }
    betaStepImpl(this, real0, real1);
    this.left = left - 1;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real0 - The bar's `real0` value: Series whose returns are the regression
   *   x (market/index)
   * @param real1 - The bar's `real1` value: Series whose returns are the regression
   *   y (security)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real0: number, real1: number): number {
    const finite = Number.isFinite;
    if (!finite(real0) || !finite(real1)) {
      throw nonFiniteBar('BETA peek', !finite(real0) ? 'real0' : 'real1');
    }
    const sp = this;
    const last_price_x = sp.last_price_x;
    const last_price_y = sp.last_price_y;
    const ret_Idx = sp.ret_Idx;
    let shift_x = sp.shift_x;
    let shift_y = sp.shift_y;
    let x = 0.0;
    if (last_price_x !== 0.0) {
      x = (real0 - last_price_x) / last_price_x;
    }
    let x2 = x - shift_x;
    let y = 0.0;
    if (last_price_y !== 0.0) {
      y = (real1 - last_price_y) / last_price_y;
    }
    let y2 = y - shift_y;
    let ret_Idx2 = ret_Idx + 1;
    if (ret_Idx2 > sp.maxIdx_ret) {
      ret_Idx2 = 0;
    }
    let S_xx = sp.S_xx + x2 * x2;
    let S_yy = sp.S_yy + y2 * y2;
    let S_xy = sp.S_xy + x2 * y2;
    let S_x = sp.S_x + x2;
    let S_y = sp.S_y + y2;
    const n = sp.n;
    let denom_scale = n * S_xx;
    let denom = denom_scale - S_x * S_x;
    if (denom < 1e-6 * denom_scale || sp.leaving_xx > 1000.0 * S_xx || sp.leaving_yy > 1000.0 * S_yy || sp.barsSinceReseed - 1 <= 0) {
      shift_y = 0.0;
      let k = ret_Idx2;
      let j = 0;
      let tmp_real = 0.0;
      for (j = 0; j < sp.optInTimePeriod; j += 1) {
        tmp_real += k !== ret_Idx ? sp.cb_ret_x[k] : x;
        shift_y += k !== ret_Idx ? sp.cb_ret_y[k] : y;
        k += 1;
        if (k >= sp.optInTimePeriod) {
          k = 0;
        }
      }
      shift_x = tmp_real / n;
      shift_y = shift_y / n;
      S_xx = 0.0;
      S_yy = 0.0;
      S_xy = 0.0;
      S_x = 0.0;
      S_y = 0.0;
      k = ret_Idx2;
      for (j = 0; j < sp.optInTimePeriod; j += 1) {
        x2 = (k !== ret_Idx ? sp.cb_ret_x[k] : x) - shift_x;
        y2 = (k !== ret_Idx ? sp.cb_ret_y[k] : y) - shift_y;
        S_xx += x2 * x2;
        S_yy += y2 * y2;
        S_xy += x2 * y2;
        S_x += x2;
        S_y += y2;
        k += 1;
        if (k >= sp.optInTimePeriod) {
          k = 0;
        }
      }
      denom_scale = n * S_xx;
      denom = denom_scale - S_x * S_x;
      if (denom < 0.0) {
        denom = 0.0;
      }
    }
    let cur_outReal = 0;
    if (denom > 1e-14 * denom_scale) {
      cur_outReal = (n * S_xy - S_x * S_y) / denom;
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
  clone(): BetaStream {
    const c = new BetaStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.S_xx = this.S_xx;
    c.S_xy = this.S_xy;
    c.S_x = this.S_x;
    c.S_y = this.S_y;
    c.last_price_x = this.last_price_x;
    c.last_price_y = this.last_price_y;
    c.shift_x = this.shift_x;
    c.shift_y = this.shift_y;
    c.leaving_xx = this.leaving_xx;
    c.leaving_yy = this.leaving_yy;
    c.S_yy = this.S_yy;
    c.barsSinceReseed = this.barsSinceReseed;
    c.n = this.n;
    c.ret_Idx = this.ret_Idx;
    c.maxIdx_ret = this.maxIdx_ret;
    c.cb_ret_x = this.cb_ret_x.slice();
    c.cb_ret_y = this.cb_ret_y.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function betaUpdateEvent(sp: BetaStream, real0: number, real1: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('BETA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real0) || !Number.isFinite(real1)) {
    throw nonFiniteBar('BETA update', !Number.isFinite(real0) ? 'real0' : 'real1');
  }
  betaStepImpl(sp, real0, real1);
  sp.left--;
  return sp.cur_outReal;
}

function betaStepImpl(sp: BetaStream, inReal0: number, inReal1: number): void {
  let j = 0;
  let k = 0;
  let x = 0.0;
  let tmp_real = inReal0;
  if (sp.last_price_x !== 0.0) {
    x = (tmp_real - sp.last_price_x) / sp.last_price_x;
  }
  sp.last_price_x = tmp_real;
  sp.cb_ret_x[sp.ret_Idx] = x;
  x -= sp.shift_x;
  let y = 0.0;
  tmp_real = inReal1;
  if (sp.last_price_y !== 0.0) {
    y = (tmp_real - sp.last_price_y) / sp.last_price_y;
  }
  sp.last_price_y = tmp_real;
  sp.cb_ret_y[sp.ret_Idx] = y;
  y -= sp.shift_y;
  sp.ret_Idx = sp.ret_Idx + 1;
  if (sp.ret_Idx > sp.maxIdx_ret) {
    sp.ret_Idx = 0;
  }
  sp.S_xx += x * x;
  sp.S_yy += y * y;
  sp.S_xy += x * y;
  sp.S_x += x;
  sp.S_y += y;
  let denom_scale = sp.n * sp.S_xx;
  let denom = denom_scale - sp.S_x * sp.S_x;
  /* Re-anchor and rebuild when the shift has gone stale. Three triggers:
   * the denominator has shrunk below 1e-6 of the scale
   * it is extracted from; OR the return that just left sat so far from the
   * shift that its squared term dwarfs what remains; OR at least every 32
   * windows.
   *
   * The outlier trigger earns its multiply and compare here, contrary to
   * what "returns are stationary" suggests: a bad tick makes one return
   * enormous, the ordinary ones fall below its ulp and are never really
   * added, and when it leaves the subtraction takes back a term they were
   * never part of. The residue is a consistent OFFSET, so the cancellation
   * trigger above cannot see it -- denom/denom_scale stays ~1 -- and only
   * the periodic re-anchor recovers, up to 32*period bars later. Measured
   * without it: a 1e8 tick left 286 of 386 bars wrong, the worst by 0.36
   * ABSOLUTE. Cost is ~3% and mostly unmeasurable on the bench corpus
   * (randwalk/GBM/trend-chop), where it fires on 0.00% of bars -- but that
   * is a corpus figure, not a bound. Isolated against the same body without
   * the disjunct it is +16-20% on a stale-quote/illiquid series (1.5% fire
   * rate) and +54-64% on constructed near-flat or gapped shapes (5.1%).
   * The cost is the reseed it triggers, so it tracks the fire rate; on data
   * that never triggers it, the compare is free.
   *
   * BOTH axes are watched, and the y one is not redundant. The denominator
   * is x-only, so it is tempting to conclude -- as an earlier draft of this
   * did -- that a y trigger catches nothing. It catches plenty: the OUTPUT
   * also reads S_xy and S_y, which a y-side outlier corrupts with nothing on
   * the x side able to see it. Measured on test_beta_outlier_transit's own
   * ladder with the spike moved from px to py: 12 of 24 rungs fail without
   * the second disjunct, worst 156x relative; 0 of 24 with it. The earlier
   * experiment that found it inert was run on an x-only corpus, where it is
   * inert by construction. TA_CORREL, fixed by the same #242 work, watches
   * both from the start; this brings BETA level. S_yy exists only to scale
   * this test -- nothing else reads it.
   *
   * The threshold is 1e3, not the 1e6 a price-scale series takes, because a
   * return amplifies: a tick multiplying the price by k puts k-1 into the
   * return and (k-1)^2 into S_xx, so the ratio when that term leaves lands
   * an order or two below the value-scale case. At 1e6 a 1e5 tick slips
   * through and leaves a flat 2.5e-5 relative error on 285 of 386 bars.
   * Pinned by test_beta_outlier_transit.
   */
  sp.barsSinceReseed -= 1;
  if (denom < 1e-6 * denom_scale || sp.leaving_xx > 1000.0 * sp.S_xx || sp.leaving_yy > 1000.0 * sp.S_yy || sp.barsSinceReseed <= 0) {
    sp.barsSinceReseed = ((32 * sp.optInTimePeriod) | 0);
    tmp_real = 0.0;
    sp.shift_y = 0.0;
    k = sp.ret_Idx;
    for (j = 0; j < sp.optInTimePeriod; j += 1) {
      tmp_real += sp.cb_ret_x[k];
      sp.shift_y += sp.cb_ret_y[k];
      k += 1;
      if (k >= sp.optInTimePeriod) {
        k = 0;
      }
    }
    sp.shift_x = tmp_real / sp.n;
    sp.shift_y = sp.shift_y / sp.n;
    sp.S_xx = 0.0;
    sp.S_yy = 0.0;
    sp.S_xy = 0.0;
    sp.S_x = 0.0;
    sp.S_y = 0.0;
    k = sp.ret_Idx;
    for (j = 0; j < sp.optInTimePeriod; j += 1) {
      x = sp.cb_ret_x[k] - sp.shift_x;
      y = sp.cb_ret_y[k] - sp.shift_y;
      sp.S_xx += x * x;
      sp.S_yy += y * y;
      sp.S_xy += x * y;
      sp.S_x += x;
      sp.S_y += y;
      k += 1;
      if (k >= sp.optInTimePeriod) {
        k = 0;
      }
    }
    denom_scale = sp.n * sp.S_xx;
    denom = denom_scale - sp.S_x * sp.S_x;
    /* n*S_xx - S_x*S_x is non-negative by Cauchy-Schwarz, but it is
     * extracted as a difference, so its SIGN is not guaranteed on a window
     * whose returns are all the same value. Enforce the invariant HERE and
     * not at the divide: a negative denom always reseeds on the same bar
     * (it makes the first trigger true whenever denom_scale is positive,
     * and denom_scale == 0 reduces that trigger to `denom < 0`), so the
     * divide below can rely on it being >= 0.
     */
    if (denom < 0.0) {
      denom = 0.0;
    }
  }
  x = sp.cb_ret_x[sp.ret_Idx] - sp.shift_x;
  y = sp.cb_ret_y[sp.ret_Idx] - sp.shift_y;
  /* Write the output.
   *
   * The denominator is tested against ITS OWN scale, not a fixed band: it
   * is quadratic in the return volatility, so an absolute 1e-14 threshold
   * stops meaning "the regressor does not vary" and starts meaning "the
   * returns are small". The literal is TA_EPSILON, and the plain `>` also
   * rejects a negative denominator rather than dividing by it.
   */
  if (denom > 1e-14 * denom_scale) {
    sp.cur_outReal = (sp.n * sp.S_xy - sp.S_x * sp.S_y) / denom;
  } else {
    sp.cur_outReal = 0.0;
  }
  /* Remove the return that leaves the window. */
  sp.leaving_xx = x * x;
  sp.leaving_yy = y * y;
  sp.S_xx -= x * x;
  sp.S_yy -= y * y;
  sp.S_xy -= x * y;
  sp.S_x -= x;
  sp.S_y -= y;
}

function betaOpenImpl(
  sp: BetaStream,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let S_xx = 0;
  let S_xy = 0;
  let S_x = 0;
  let S_y = 0;
  let last_price_x = 0;
  let last_price_y = 0;
  let tmp_real = 0;
  let shift_x = 0;
  let shift_y = 0;
  let denom = 0;
  let denom_scale = 0;
  let leaving_xx = 0;
  let leaving_yy = 0;
  let S_yy = 0;
  let j = 0;
  let k = 0;
  let barsSinceReseed = 0;
  let x = 0;
  let y = 0;
  let n = 0;
  let i = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let ret_x!: Float64Array;
  let ret_y!: Float64Array;
  let ret_Idx = 0;
  let maxIdx_ret = 0;
  const historyLen = inReal0.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inReal1.length !== inReal0.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  S_xx = 0.0;
  S_xy = 0.0;
  S_x = 0.0;
  S_y = 0.0;
  last_price_x = 0.0;
  last_price_y = 0.0;
  tmp_real = 0.0;
  shift_x = 0.0;
  shift_y = 0.0;
  denom = 0.0;
  denom_scale = 0.0;
  leaving_xx = 0.0;
  leaving_yy = 0.0;
  S_yy = 0.0;
  n = 0.0;
  /* sum of x * x */
  /* sum of x * y */
  /* sum of x */
  /* sum of y */
  /* the last price read from inReal0 */
  /* the last price read from inReal1 */
  /* temporary variable */
  /* origin the x returns are measured against */
  /* origin the y returns are measured against */
  /* n*S_xx - S_x*S_x, the regression denominator */
  /* n*S_xx, the scale denom is extracted from */
  /* squared x deviation the previous bar removed */
  /* squared y deviation the previous bar removed */
  /* sum of y * y, carried ONLY for the outlier trigger */
  /* the 'x' value, which is the last change between values in inReal0 */
  /* the 'y' value, which is the last change between values in inReal1 */
  /* The returns in the window: a divide each, and every bar reads one again
   * when it leaves.
   */
  /* DESCRIPTION OF ALGORITHM:
   *   The Beta 'algorithm' is a measure of a stocks volatility vs from index. The index prices
   *   are given in inReal0 and the stock prices are given in inReal1. The size of these vectors
   *   should be equal. The algorithm is to calculate the change between prices in both vectors
   *   and then 'plot' these changes are points in the Euclidean plane. The x value of the point
   *   is market return and the y value is the security return. The beta value is the slope of a
   *   linear regression through these points. A beta of 1 is simple the line y=x, so the stock
   *   varies percisely with the market. A beta of less than one means the stock varies less than
   *   the market and a beta of more than one means the stock varies more than market. A related
   *   value is the Alpha value (see TA_ALPHA) which is the Y-intercept of the same linear regression.
   */
  /* Validate the calculation method type and
   * identify the minimum number of input
   * consume before the first value is output..
   */
  nbInitialElementNeeded = optInTimePeriod;
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Consume first input. */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ret_x = new Float64Array(optInTimePeriod);
  ret_y = new Float64Array(optInTimePeriod);
  maxIdx_ret = optInTimePeriod - 1;
  ret_Idx = 0;
  i = startIdx - nbInitialElementNeeded;
  last_price_x = inReal0[i];
  last_price_y = inReal1[i];
  /* Measure the returns against a shift near the window, as TA_VAR does for
   * its values (#118) and TA_CORREL for its prices (#242).
   *
   * Returns are near-zero-mean, so on a series that jitters this changes
   * little. It is decisive on a series that DRIFTS: a steadily rising price
   * gives near-identical returns, S_x*S_x then equals n*S_xx to every digit,
   * and the denominator n*S_xx - S_x*S_x is left as pure rounding noise --
   * measured at +/-2e-16 of its own scale, sign included. Wilkinson's BIG and
   * LITTLE are exactly that shape, and beta of such a series against itself
   * came back 0 instead of 1.
   *
   * Anchor on the window's first return here; every later re-anchor uses the
   * window mean, which is better centred but costs a pass this one cannot
   * afford before the sums exist.
   */
  i += 1;
  /* A return needs a non-zero base price and nothing more: the test is exact,
   * not the fixed TA_IS_ZERO band it used to be. A price carries the quote
   * unit, so that band declared every bar of a small-quoted instrument
   * "no previous price", left every return at -shift, and collapsed beta to
   * zero (issue #253).
   */
  if (last_price_x !== 0.0) {
    shift_x = (inReal0[i] - last_price_x) / last_price_x;
  }
  if (last_price_y !== 0.0) {
    shift_y = (inReal1[i] - last_price_y) / last_price_y;
  }
  while (i < startIdx) {
    x = 0.0;
    tmp_real = inReal0[i];
    if (last_price_x !== 0.0) {
      x = (tmp_real - last_price_x) / last_price_x;
    }
    last_price_x = tmp_real;
    ret_x[ret_Idx] = x;
    x -= shift_x;
    y = 0.0;
    tmp_real = inReal1[i++];
    if (last_price_y !== 0.0) {
      y = (tmp_real - last_price_y) / last_price_y;
    }
    last_price_y = tmp_real;
    ret_y[ret_Idx] = y;
    y -= shift_y;
    ret_Idx++;
    if (ret_Idx > maxIdx_ret) {
      ret_Idx = 0;
    }
    S_xx += x * x;
    S_yy += y * y;
    S_xy += x * y;
    S_x += x;
    S_y += y;
  }
  outIdx = 0;
  /* First output always start at index zero */
  n = optInTimePeriod;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  do {
    x = 0.0;
    tmp_real = inReal0[i];
    if (last_price_x !== 0.0) {
      x = (tmp_real - last_price_x) / last_price_x;
    }
    last_price_x = tmp_real;
    ret_x[ret_Idx] = x;
    x -= shift_x;
    y = 0.0;
    tmp_real = inReal1[i++];
    if (last_price_y !== 0.0) {
      y = (tmp_real - last_price_y) / last_price_y;
    }
    last_price_y = tmp_real;
    ret_y[ret_Idx] = y;
    y -= shift_y;
    ret_Idx++;
    if (ret_Idx > maxIdx_ret) {
      ret_Idx = 0;
    }
    S_xx += x * x;
    S_yy += y * y;
    S_xy += x * y;
    S_x += x;
    S_y += y;
    denom_scale = n * S_xx;
    denom = denom_scale - S_x * S_x;
    /* Re-anchor and rebuild when the shift has gone stale. Three triggers:
     * the denominator has shrunk below 1e-6 of the scale
     * it is extracted from; OR the return that just left sat so far from the
     * shift that its squared term dwarfs what remains; OR at least every 32
     * windows.
     *
     * The outlier trigger earns its multiply and compare here, contrary to
     * what "returns are stationary" suggests: a bad tick makes one return
     * enormous, the ordinary ones fall below its ulp and are never really
     * added, and when it leaves the subtraction takes back a term they were
     * never part of. The residue is a consistent OFFSET, so the cancellation
     * trigger above cannot see it -- denom/denom_scale stays ~1 -- and only
     * the periodic re-anchor recovers, up to 32*period bars later. Measured
     * without it: a 1e8 tick left 286 of 386 bars wrong, the worst by 0.36
     * ABSOLUTE. Cost is ~3% and mostly unmeasurable on the bench corpus
     * (randwalk/GBM/trend-chop), where it fires on 0.00% of bars -- but that
     * is a corpus figure, not a bound. Isolated against the same body without
     * the disjunct it is +16-20% on a stale-quote/illiquid series (1.5% fire
     * rate) and +54-64% on constructed near-flat or gapped shapes (5.1%).
     * The cost is the reseed it triggers, so it tracks the fire rate; on data
     * that never triggers it, the compare is free.
     *
     * BOTH axes are watched, and the y one is not redundant. The denominator
     * is x-only, so it is tempting to conclude -- as an earlier draft of this
     * did -- that a y trigger catches nothing. It catches plenty: the OUTPUT
     * also reads S_xy and S_y, which a y-side outlier corrupts with nothing on
     * the x side able to see it. Measured on test_beta_outlier_transit's own
     * ladder with the spike moved from px to py: 12 of 24 rungs fail without
     * the second disjunct, worst 156x relative; 0 of 24 with it. The earlier
     * experiment that found it inert was run on an x-only corpus, where it is
     * inert by construction. TA_CORREL, fixed by the same #242 work, watches
     * both from the start; this brings BETA level. S_yy exists only to scale
     * this test -- nothing else reads it.
     *
     * The threshold is 1e3, not the 1e6 a price-scale series takes, because a
     * return amplifies: a tick multiplying the price by k puts k-1 into the
     * return and (k-1)^2 into S_xx, so the ratio when that term leaves lands
     * an order or two below the value-scale case. At 1e6 a 1e5 tick slips
     * through and leaves a flat 2.5e-5 relative error on 285 of 386 bars.
     * Pinned by test_beta_outlier_transit.
     */
    barsSinceReseed -= 1;
    if (denom < 1e-6 * denom_scale || leaving_xx > 1000.0 * S_xx || leaving_yy > 1000.0 * S_yy || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      tmp_real = 0.0;
      shift_y = 0.0;
      k = ret_Idx;
      for (j = 0; j < optInTimePeriod; j += 1) {
        tmp_real += ret_x[k];
        shift_y += ret_y[k];
        k += 1;
        if (k >= optInTimePeriod) {
          k = 0;
        }
      }
      shift_x = tmp_real / n;
      shift_y = shift_y / n;
      S_xx = 0.0;
      S_yy = 0.0;
      S_xy = 0.0;
      S_x = 0.0;
      S_y = 0.0;
      k = ret_Idx;
      for (j = 0; j < optInTimePeriod; j += 1) {
        x = ret_x[k] - shift_x;
        y = ret_y[k] - shift_y;
        S_xx += x * x;
        S_yy += y * y;
        S_xy += x * y;
        S_x += x;
        S_y += y;
        k += 1;
        if (k >= optInTimePeriod) {
          k = 0;
        }
      }
      denom_scale = n * S_xx;
      denom = denom_scale - S_x * S_x;
      /* n*S_xx - S_x*S_x is non-negative by Cauchy-Schwarz, but it is
       * extracted as a difference, so its SIGN is not guaranteed on a window
       * whose returns are all the same value. Enforce the invariant HERE and
       * not at the divide: a negative denom always reseeds on the same bar
       * (it makes the first trigger true whenever denom_scale is positive,
       * and denom_scale == 0 reduces that trigger to `denom < 0`), so the
       * divide below can rely on it being >= 0.
       */
      if (denom < 0.0) {
        denom = 0.0;
      }
    }
    x = ret_x[ret_Idx] - shift_x;
    y = ret_y[ret_Idx] - shift_y;
    /* Write the output.
     *
     * The denominator is tested against ITS OWN scale, not a fixed band: it
     * is quadratic in the return volatility, so an absolute 1e-14 threshold
     * stops meaning "the regressor does not vary" and starts meaning "the
     * returns are small". The literal is TA_EPSILON, and the plain `>` also
     * rejects a negative denominator rather than dividing by it.
     */
    if (denom > 1e-14 * denom_scale) {
      outReal[((outIdx++ * outStride) | 0)] = (n * S_xy - S_x * S_y) / denom;
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
    /* Remove the return that leaves the window. */
    leaving_xx = x * x;
    leaving_yy = y * y;
    S_xx -= x * x;
    S_yy -= y * y;
    S_xy -= x * y;
    S_x -= x;
    S_y -= y;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_ret = maxIdx_ret + 1;
  if (capCb_ret > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.S_xx = S_xx;
  sp.S_xy = S_xy;
  sp.S_x = S_x;
  sp.S_y = S_y;
  sp.last_price_x = last_price_x;
  sp.last_price_y = last_price_y;
  sp.shift_x = shift_x;
  sp.shift_y = shift_y;
  sp.leaving_xx = leaving_xx;
  sp.leaving_yy = leaving_yy;
  sp.S_yy = S_yy;
  sp.barsSinceReseed = barsSinceReseed;
  sp.n = n;
  sp.ret_Idx = ret_Idx;
  sp.maxIdx_ret = maxIdx_ret;
  sp.cb_ret_x = ret_x;
  sp.cb_ret_y = ret_y;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function betaOpenAndFillInternal(
  core: Core,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): BetaStream {
  const sp = BetaStream.of();
  const retCode = betaOpenImpl(sp, inReal0, inReal1, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BETA openAndFill', inReal0.length, startIdx, betaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && betaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('BETA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('BETA openAndFill', retCode);
}

/** @internal */
export function betaOpenInternal(
  core: Core,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): BetaStream {
  const sp = BetaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = betaOpenImpl(sp, inReal0, inReal1, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BETA open', inReal0.length, startIdx, betaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && betaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('BETA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('BETA open', retCode);
}

/** @internal */
export function betaOpenPositional(
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): BetaStream {
  optInTimePeriod = requireInt32('BETA open', 'timePeriod', optInTimePeriod);
  requireArgument('BETA open', 'real0', inReal0);
  requireHistory('BETA open', 'real0', inReal0.length);
  requireArgument('BETA open', 'real1', inReal1);
  requireHistoryLength('BETA open', 'real1', inReal1.length, inReal0.length);
  return betaOpenInternal(core, float64(inReal0), float64(inReal1), 0, optInTimePeriod);
}

/** @internal */
export function betaOpenAndFillPositional(
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): BetaStream {
  optInTimePeriod = requireInt32('BETA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('BETA openAndFill', 'real0', inReal0);
  requireHistory('BETA openAndFill', 'real0', inReal0.length);
  requireArgument('BETA openAndFill', 'real1', inReal1);
  const guardLookback = betaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('BETA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('BETA openAndFill', inReal0.length, guardLookback);
  requireHistoryLength('BETA openAndFill', 'real1', inReal1.length, inReal0.length);
  requireOutput('BETA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inReal0F64 = float64(inReal0);
  const inReal1F64 = float64(inReal1);
  if (outReal.buffer === inReal0F64.buffer && outReal.byteOffset === inReal0F64.byteOffset) {
    throw sharedMemory('BETA openAndFill', 'outReal', 'real0');
  }
  if (outReal.buffer === inReal1F64.buffer && outReal.byteOffset === inReal1F64.byteOffset) {
    throw sharedMemory('BETA openAndFill', 'outReal', 'real1');
  }
  if (guardOutLen > 0 && overlaps(outReal, inReal0F64)) {
    throw sharedMemory('BETA openAndFill', 'outReal', 'real0');
  }
  if (guardOutLen > 0 && overlaps(outReal, inReal1F64)) {
    throw sharedMemory('BETA openAndFill', 'outReal', 'real1');
  }
  return betaOpenAndFillInternal(core, inReal0F64, inReal1F64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live BETA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link beta} there.
 *
 * @param real0 - Warm-up history. Series whose returns are the regression x
 *   (market/index)
 * @param real1 - Warm-up history. Series whose returns are the regression y
 *   (security)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BetaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `betaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { betaOpen } from 'ta-lib';
 *
 * const series0 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const series1 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 7) % 40 - 20) * ((i + 7) % 40 - 20) / 20.0);
 * const stream = betaOpen(series0, series1, { timePeriod: 5 });
 * const peeked = stream.peek(100.9, 101.3); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 101.3); // the bar closes
 * ```
 */
export function betaOpen(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: BetaOptions): BetaStream {
  const o = betaOptionsOf('BETA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('BETA open', o.core);
  return betaOpenPositional(real0, real1, optInTimePeriod, core);
}

/**
 * {@link betaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link beta}.
 *
 * @param real0 - Warm-up history. Series whose returns are the regression x
 *   (market/index)
 * @param real1 - Warm-up history. Series whose returns are the regression y
 *   (security)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link BetaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link beta} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `betaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { betaOpenAndFill } from 'ta-lib';
 *
 * const series0 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const series1 = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 7) % 40 - 20) * ((i + 7) % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = betaOpenAndFill(series0, series1, {
 *   timePeriod: 5,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function betaOpenAndFill(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: BetaOptions): BetaResult & { stream: BetaStream } {
  const o = betaOptionsOf('BETA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('BETA openAndFill', o.core);
  const capacity = fillCapacity(betaLookbackPositional(optInTimePeriod, core), real0, real1);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = betaOpenAndFillPositional(real0, real1, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
