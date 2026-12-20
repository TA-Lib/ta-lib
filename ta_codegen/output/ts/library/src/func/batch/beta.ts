// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MW       Michael Williamson
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  122006 MW    Initial Version
 *  071626 MF,CC Fix reversed inReal0/inReal1 roles in the algorithm
 *               description: inReal0 holds the index prices and inReal1
 *               the stock prices (SourceForge bug 98).
 *  082326 MF    Fix #242. Cancellation-free regression sums (shifted returns
 *               + reseed) and a scale-relative denominator test.
 *  082326 MF,CC #242 follow-up: restore TA_VAR's outlier trigger, at 1e3,
 *               on BOTH axes -- the output reads S_xy and S_y too.
 *  082326 MF,CC Fix #253. Test the base price of a return exactly instead of
 *               against the fixed TA_IS_ZERO band, which collapsed beta to
 *               zero for any instrument quoted small enough to fall under it.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, betaLookbackPositional, betaOptionsOf } from '../shared/beta.ts';
import type { BetaOptions, BetaResult, betaLookback } from '../shared/beta.ts';

/** @internal */
export function betaImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal0: Float64Array,
  inReal1: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let S_xx = 0;
  let S_xy = 0;
  let S_x = 0;
  let S_y = 0;
  let last_price_x = 0;
  let last_price_y = 0;
  let trailing_last_price_x = 0;
  let trailing_last_price_y = 0;
  let tmp_real = 0;
  let shift_x = 0;
  let shift_y = 0;
  let denom = 0;
  let denom_scale = 0;
  let prev_x = 0;
  let leaving_xx = 0;
  let leaving_yy = 0;
  let S_yy = 0;
  let prev_y = 0;
  let j = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  let x = 0;
  let y = 0;
  let n = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let nbInitialElementNeeded = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  S_xx = 0.0;
  S_xy = 0.0;
  S_x = 0.0;
  S_y = 0.0;
  last_price_x = 0.0;
  last_price_y = 0.0;
  trailing_last_price_x = 0.0;
  trailing_last_price_y = 0.0;
  tmp_real = 0.0;
  shift_x = 0.0;
  shift_y = 0.0;
  denom = 0.0;
  denom_scale = 0.0;
  prev_x = 0.0;
  leaving_xx = 0.0;
  leaving_yy = 0.0;
  S_yy = 0.0;
  prev_y = 0.0;
  n = 0.0;
  /* sum of x * x */
  /* sum of x * y */
  /* sum of x */
  /* sum of y */
  /* the last price read from inReal0 */
  /* the last price read from inReal1 */
  /* same as last_price_x except used to remove elements from the trailing summation */
  /* same as last_price_y except used to remove elements from the trailing summation */
  /* temporary variable */
  /* origin the x returns are measured against */
  /* origin the y returns are measured against */
  /* n*S_xx - S_x*S_x, the regression denominator */
  /* n*S_xx, the scale denom is extracted from */
  /* price walked forward when rebuilding the window */
  /* squared x deviation the previous bar removed */
  /* squared y deviation the previous bar removed */
  /* sum of y * y, carried ONLY for the outlier trigger */
  /* the 'x' value, which is the last change between values in inReal0 */
  /* the 'y' value, which is the last change between values in inReal1 */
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
    return RetCode.SUCCESS;
  }
  /* Consume first input. */
  trailingIdx = startIdx - nbInitialElementNeeded;
  trailing_last_price_x = inReal0[trailingIdx];
  last_price_x = trailing_last_price_x;
  trailing_last_price_y = inReal1[trailingIdx];
  last_price_y = trailing_last_price_y;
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
  i = ++trailingIdx;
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
    tmp_real = inReal0[i];
    if (last_price_x !== 0.0) {
      x = (tmp_real - last_price_x) / last_price_x - shift_x;
    } else {
      x = -shift_x;
    }
    last_price_x = tmp_real;
    tmp_real = inReal1[i++];
    if (last_price_y !== 0.0) {
      y = (tmp_real - last_price_y) / last_price_y - shift_y;
    } else {
      y = -shift_y;
    }
    last_price_y = tmp_real;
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
    tmp_real = inReal0[i];
    if (last_price_x !== 0.0) {
      x = (tmp_real - last_price_x) / last_price_x - shift_x;
    } else {
      x = -shift_x;
    }
    last_price_x = tmp_real;
    tmp_real = inReal1[i++];
    if (last_price_y !== 0.0) {
      y = (tmp_real - last_price_y) / last_price_y - shift_y;
    } else {
      y = -shift_y;
    }
    last_price_y = tmp_real;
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
     *
     * Reading the window here is safe when outReal aliases an input: the
     * outputs written so far occupy [0, outIdx-1] while windowStart-1 is
     * startIdx-optInTimePeriod+outIdx, which is >= outIdx.
     */
    barsSinceReseed -= 1;
    if (denom < 1e-6 * denom_scale || leaving_xx > 1000.0 * S_xx || leaving_yy > 1000.0 * S_yy || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = trailingIdx;
      /* Walk the window forward from the price the trailing cursor already
       * carries. A return needs its predecessor, and reading inReal[j-1]
       * would reach one slot BEFORE the window -- which the batch can do and
       * a streaming ring sized for the window cannot. trailing_last_price_*
       * IS that predecessor, so carrying it forward keeps every read inside
       * [trailingIdx, i-1] and the two paths stay identical.
       */
      prev_x = trailing_last_price_x;
      prev_y = trailing_last_price_y;
      tmp_real = 0.0;
      shift_y = 0.0;
      for (j = windowStart; j < i; j += 1) {
        if (prev_x !== 0.0) {
          tmp_real += (inReal0[j] - prev_x) / prev_x;
        }
        prev_x = inReal0[j];
        if (prev_y !== 0.0) {
          shift_y += (inReal1[j] - prev_y) / prev_y;
        }
        prev_y = inReal1[j];
      }
      shift_x = tmp_real / n;
      shift_y = shift_y / n;
      prev_x = trailing_last_price_x;
      prev_y = trailing_last_price_y;
      S_xx = 0.0;
      S_yy = 0.0;
      S_xy = 0.0;
      S_x = 0.0;
      S_y = 0.0;
      for (j = windowStart; j < i; j += 1) {
        if (prev_x !== 0.0) {
          x = (inReal0[j] - prev_x) / prev_x - shift_x;
        } else {
          x = -shift_x;
        }
        prev_x = inReal0[j];
        if (prev_y !== 0.0) {
          y = (inReal1[j] - prev_y) / prev_y - shift_y;
        } else {
          y = -shift_y;
        }
        prev_y = inReal1[j];
        S_xx += x * x;
        S_yy += y * y;
        S_xy += x * y;
        S_x += x;
        S_y += y;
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
    /* Always read the trailing before writing the output because the input and output
     * buffer can be the same.
     */
    tmp_real = inReal0[trailingIdx];
    if (trailing_last_price_x !== 0.0) {
      x = (tmp_real - trailing_last_price_x) / trailing_last_price_x - shift_x;
    } else {
      x = -shift_x;
    }
    trailing_last_price_x = tmp_real;
    tmp_real = inReal1[trailingIdx];
    trailingIdx += 1;
    if (trailing_last_price_y !== 0.0) {
      y = (tmp_real - trailing_last_price_y) / trailing_last_price_y - shift_y;
    } else {
      y = -shift_y;
    }
    trailing_last_price_y = tmp_real;
    /* Write the output.
     *
     * The denominator is tested against ITS OWN scale, not a fixed band: it
     * is quadratic in the return volatility, so an absolute 1e-14 threshold
     * stops meaning "the regressor does not vary" and starts meaning "the
     * returns are small". The literal is TA_EPSILON, and the plain `>` also
     * rejects a negative denominator rather than dividing by it.
     */
    if (denom > 1e-14 * denom_scale) {
      outReal[outIdx++] = (n * S_xy - S_x * S_y) / denom;
    } else {
      outReal[outIdx++] = 0.0;
    }
    /* Remove the calculation starting with the trailingIdx. */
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
  return RetCode.SUCCESS;
}

/** @internal */
export function betaPositional(
  startIdx: number,
  endIdx: number,
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('BETA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('BETA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('BETA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('BETA', startIdx, endIdx);
  }
  const guardLookback = betaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('BETA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal0 == null || typeof inReal0 !== 'object' || !(inReal0.length >= guardInLen) || !Number.isInteger(inReal0.length)) {
    requireLength('BETA', 'real0', inReal0, guardInLen);
  }
  if (inReal1 == null || typeof inReal1 !== 'object' || !(inReal1.length >= guardInLen) || !Number.isInteger(inReal1.length)) {
    requireLength('BETA', 'real1', inReal1, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('BETA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inReal0F64 = float64(inReal0);
  const inReal1F64 = float64(inReal1);
  let inReal0Body = inReal0F64;
  let inReal1Body = inReal1F64;
  if (outReal !== inReal0F64 && overlaps(outReal, inReal0F64)) {
    if (overlapsPartly(outReal, inReal0F64)) {
      throw sharedMemory('BETA', 'outReal', 'real0');
    }
    inReal0Body = outReal;
  }
  if (outReal !== inReal1F64 && overlaps(outReal, inReal1F64)) {
    if (overlapsPartly(outReal, inReal1F64)) {
      throw sharedMemory('BETA', 'outReal', 'real1');
    }
    inReal1Body = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = betaImpl(core, startIdx, endIdx, inReal0Body, inReal1Body, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BETA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Beta measures how much one series moves relative to another by regressing their
 * percentage returns over a rolling window. It is the slope of the least-squares
 * regression of `real1` returns against `real0` returns. Measured against a market
 * index, a beta of 1 moves with the index; below 1 is less volatile, above 1 more
 * volatile.
 *
 * Formula and more info at
 * [ta-lib.org/functions/beta](https://ta-lib.org/functions/beta).
 *
 * **Notes**
 * - **The inputs are assumed positive.** The previous price is each return's
 *   divisor. Where it is exactly 0 the return counts as 0; no error is returned. A
 *   series that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link betaLookback} is a success with empty outputs.
 *
 * @param real0 - Series whose returns are the regression x (market/index)
 * @param real1 - Series whose returns are the regression y (security)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link BetaOptions}.
 * @returns `begIdx` and the values; see {@link BetaResult}. Each output is a view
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
 * import { beta } from 'ta-lib';
 *
 * const series0 = new Float64Array(252); // your data, oldest first
 * const series1 = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = beta(series0, series1, { timePeriod: 5 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`correl`](https://ta-lib.org/functions/correl)
 * @see [`linearregSlope`](https://ta-lib.org/functions/linearreg_slope)
 * @see [`var_`](https://ta-lib.org/functions/var)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 */
export function beta(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: BetaOptions): BetaResult {
  const o = betaOptionsOf('BETA', options);
  if (o.endIdx === undefined) {
    if (real0 == null || typeof real0 !== 'object' || !(real0.length >= 1) || !Number.isInteger(real0.length)) {
      requireSeries('BETA', 'real0', real0);
    }
    if (real1 == null || typeof real1 !== 'object' || !(real1.length >= 1) || !Number.isInteger(real1.length)) {
      requireSeries('BETA', 'real1', real1);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('BETA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real0.length - 1 : o.endIdx;
  const inReal0 = real0;
  const inReal1 = real1;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('BETA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('BETA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('BETA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('BETA', startIdx, endIdx);
  }
  const guardLookback = betaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('BETA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal0 == null || typeof inReal0 !== 'object' || !(inReal0.length >= guardInLen) || !Number.isInteger(inReal0.length)) {
    requireLength('BETA', 'real0', inReal0, guardInLen);
  }
  if (inReal1 == null || typeof inReal1 !== 'object' || !(inReal1.length >= guardInLen) || !Number.isInteger(inReal1.length)) {
    requireLength('BETA', 'real1', inReal1, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('BETA', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inReal0Slot = Array.isArray(inReal0) ? inputSlot(0, inReal0, endIdx + 1) : null;
  const inReal0F64 = inReal0Slot === null ? float64(inReal0) : inReal0Slot;
  if (inReal0Slot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inReal0Slot[i] = inReal0[i];
    }
  }
  const inReal1Slot = Array.isArray(inReal1) ? inputSlot(1, inReal1, endIdx + 1) : null;
  const inReal1F64 = inReal1Slot === null ? float64(inReal1) : inReal1Slot;
  if (inReal1Slot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inReal1Slot[i] = inReal1[i];
    }
  }
  let inReal0Body = inReal0F64;
  let inReal1Body = inReal1F64;
  if (outRealArg !== undefined && inReal0F64 === inReal0 && outReal !== inReal0F64 && overlaps(outReal, inReal0F64)) {
    if (overlapsPartly(outReal, inReal0F64)) {
      throw sharedMemory('BETA', 'outReal', 'real0');
    }
    inReal0Body = outReal;
  }
  if (outRealArg !== undefined && inReal1F64 === inReal1 && outReal !== inReal1F64 && overlaps(outReal, inReal1F64)) {
    if (overlapsPartly(outReal, inReal1F64)) {
      throw sharedMemory('BETA', 'outReal', 'real1');
    }
    inReal1Body = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = betaImpl(core, startIdx, endIdx, inReal0Body, inReal1Body, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inReal0Slot);
  returnInput(1, inReal1Slot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BETA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
