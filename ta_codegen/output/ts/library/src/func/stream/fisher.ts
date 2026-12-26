// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, fisherLookbackPositional, fisherOptionsOf } from '../shared/fisher.ts';
import type { FisherOptions, FisherResult } from '../shared/fisher.ts';
import type { fisher } from '../batch/fisher.ts';

/**** Streaming API *****/

/* Using fisher_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live FISHER stream: one value per closed bar, bit-identical to {@link fisher}
 * over the same series. Open it with {@link fisherOpen} or
 * {@link fisherOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/fisher](https://ta-lib.org/functions/fisher).
 */
export class FisherStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  highest: number = 0;
  /** @internal */
  lowest: number = 0;
  /** @internal */
  smoothed: number = 0;
  /** @internal */
  prevFish: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  highestIdx: number = 0;
  /** @internal */
  lowestIdx: number = 0;
  /** @internal */
  i: number = 0;
  /** @internal */
  today: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inHigh: Float64Array = new Float64Array(1);
  /** @internal */
  x_inLow: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outFisher: number = 0;
  /** @internal */
  cur_outTrigger: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): FisherStream {
    return new FisherStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link fisher} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('FISHER advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link FisherOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: FisherOut): FisherOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('FISHER update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('FISHER update', 'FisherOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('FISHER update', !Number.isFinite(high) ? 'high' : 'low');
    }
    fisherStepImpl(this, high, low);
    this.outRangeCount++;
    if (out === undefined) {
      out = new FisherOut();
    }
    out.outFisher = this.cur_outFisher;
    out.outTrigger = this.cur_outTrigger;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link FisherOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: FisherOut): FisherOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('FISHER peek', 'FisherOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('FISHER peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let price = 0;
    let ratio = 0;
    let fish = 0;
    let tempReal = 0;
    let tempHigh = 0;
    let tempLow = 0;
    let cur_outFisher = 0;
    let cur_outTrigger = 0;
    let highest = sp.highest;
    let highestIdx = sp.highestIdx;
    let i = 0;
    let lowest = sp.lowest;
    let lowestIdx = sp.lowestIdx;
    let smoothed = sp.smoothed;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkVal1 = 0;
    pkSlot0 = sp.today & sp.xMask;
    pkVal0 = inHigh;
    pkVal1 = inLow;
    /* The channel, over the midpoints rather than over the highs and the
     * lows separately: this indicator reads one series, which happens to be
     * (H+L)/2, so both extremes come from that same series. STOCH's shape,
     * with the midpoint recomputed on the rare rescan rather than held in a
     * buffer the caller would have to own.
     */
    price = (pkVal0 + pkVal1) / 2.0;
    if (highestIdx < sp.trailingIdx) {
      highestIdx = sp.trailingIdx;
      tempHigh = ((highestIdx & sp.xMask) !== pkSlot0) ? sp.x_inHigh[highestIdx & sp.xMask] : pkVal0;
      tempLow = ((highestIdx & sp.xMask) !== pkSlot0) ? sp.x_inLow[highestIdx & sp.xMask] : pkVal1;
      highest = (tempHigh + tempLow) / 2.0;
      i = highestIdx;
      while (++i < sp.today) {
        tempHigh = sp.x_inHigh[i & sp.xMask];
        tempLow = sp.x_inLow[i & sp.xMask];
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal > highest) {
          highestIdx = i;
          highest = tempReal;
        }
      }
      if (i <= sp.today) {
        tempHigh = pkVal0;
        tempLow = pkVal1;
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal > highest) {
          highest = tempReal;
        }
      }
    } else if (price >= highest) {
      highest = price;
    }
    if (lowestIdx < sp.trailingIdx) {
      lowestIdx = sp.trailingIdx;
      tempHigh = ((lowestIdx & sp.xMask) !== pkSlot0) ? sp.x_inHigh[lowestIdx & sp.xMask] : pkVal0;
      tempLow = ((lowestIdx & sp.xMask) !== pkSlot0) ? sp.x_inLow[lowestIdx & sp.xMask] : pkVal1;
      lowest = (tempHigh + tempLow) / 2.0;
      i = lowestIdx;
      while (++i < sp.today) {
        tempHigh = sp.x_inHigh[i & sp.xMask];
        tempLow = sp.x_inLow[i & sp.xMask];
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal < lowest) {
          lowestIdx = i;
          lowest = tempReal;
        }
      }
      if (i <= sp.today) {
        tempHigh = pkVal0;
        tempLow = pkVal1;
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal < lowest) {
          lowest = tempReal;
        }
      }
    } else if (price <= lowest) {
      lowest = price;
    }
    /* A flat window answers the neutral position rather than dividing by
     * its own zero range. The band is the range against its own two
     * extremes, STOCH's test: a fixed constant answers "flat" for every
     * window of an instrument quoted below it (#253), and an exact test
     * divides a machine-flat window into noise (#107). At 0.5 the bar
     * contributes nothing and both recursions decay on their own
     * coefficients.
     */
    tempReal = highest - lowest;
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest)))) {
      ratio = (price - lowest) / tempReal;
    } else {
      ratio = 0.5;
    }
    /* The listing's .33*2*(r-.5) + .67*Value1[1]. */
    smoothed = fma(0.67, smoothed, 0.33 * 2.0 * (ratio - 0.5));
    /* The clamp is what keeps atanh finite, and the CLAMPED smoothed is what
     * the next bar's smoothing reads -- the listing assigns it back to
     * Value1 rather than holding it for the transform alone.
     */
    if (smoothed > 0.99) {
      smoothed = 0.999;
    }
    if (smoothed < -0.99) {
      smoothed = -0.999;
    }
    fish = fma(0.5, Math.log((1.0 + smoothed) / (1.0 - smoothed)), 0.5 * sp.prevFish);
    cur_outFisher = fish;
    /* The author's second plot is Fish[1]: the previous bar's smoothed,
     * which at the first output bar is the zero seed when no unstable
     * period was discarded, and the computed smoothed of the bar before it
     * when one was.
     */
    cur_outTrigger = sp.prevFish;
    if (out === undefined) {
      out = new FisherOut();
    }
    out.outFisher = cur_outFisher;
    out.outTrigger = cur_outTrigger;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link FisherOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: FisherOut): FisherOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('FISHER value', 'FisherOut');
    }
    if (out === undefined) {
      out = new FisherOut();
    }
    out.outFisher = this.cur_outFisher;
    out.outTrigger = this.cur_outTrigger;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): FisherStream {
    const c = new FisherStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.highest = this.highest;
    c.lowest = this.lowest;
    c.smoothed = this.smoothed;
    c.prevFish = this.prevFish;
    c.trailingIdx = this.trailingIdx;
    c.highestIdx = this.highestIdx;
    c.lowestIdx = this.lowestIdx;
    c.i = this.i;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inHigh = this.x_inHigh.slice();
    c.x_inLow = this.x_inLow.slice();
    c.cur_outFisher = this.cur_outFisher;
    c.cur_outTrigger = this.cur_outTrigger;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one FISHER bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class FisherOut {
  /** Fisher Transform value. */
  outFisher: number = NaN;
  /** Fisher value of the previous bar. */
  outTrigger: number = NaN;
}

function fisherStepImpl(sp: FisherStream, inHigh: number, inLow: number): void {
  let price = 0;
  let ratio = 0;
  let fish = 0;
  let tempReal = 0;
  let tempHigh = 0;
  let tempLow = 0;
  sp.x_inHigh[sp.today & sp.xMask] = inHigh;
  sp.x_inLow[sp.today & sp.xMask] = inLow;
  /* The channel, over the midpoints rather than over the highs and the
   * lows separately: this indicator reads one series, which happens to be
   * (H+L)/2, so both extremes come from that same series. STOCH's shape,
   * with the midpoint recomputed on the rare rescan rather than held in a
   * buffer the caller would have to own.
   */
  price = (sp.x_inHigh[sp.today & sp.xMask] + sp.x_inLow[sp.today & sp.xMask]) / 2.0;
  if (sp.highestIdx < sp.trailingIdx) {
    sp.highestIdx = sp.trailingIdx;
    tempHigh = sp.x_inHigh[sp.highestIdx & sp.xMask];
    tempLow = sp.x_inLow[sp.highestIdx & sp.xMask];
    sp.highest = (tempHigh + tempLow) / 2.0;
    sp.i = sp.highestIdx;
    while (++sp.i <= sp.today) {
      tempHigh = sp.x_inHigh[sp.i & sp.xMask];
      tempLow = sp.x_inLow[sp.i & sp.xMask];
      tempReal = (tempHigh + tempLow) / 2.0;
      if (tempReal > sp.highest) {
        sp.highestIdx = sp.i;
        sp.highest = tempReal;
      }
    }
  } else if (price >= sp.highest) {
    sp.highestIdx = sp.today;
    sp.highest = price;
  }
  if (sp.lowestIdx < sp.trailingIdx) {
    sp.lowestIdx = sp.trailingIdx;
    tempHigh = sp.x_inHigh[sp.lowestIdx & sp.xMask];
    tempLow = sp.x_inLow[sp.lowestIdx & sp.xMask];
    sp.lowest = (tempHigh + tempLow) / 2.0;
    sp.i = sp.lowestIdx;
    while (++sp.i <= sp.today) {
      tempHigh = sp.x_inHigh[sp.i & sp.xMask];
      tempLow = sp.x_inLow[sp.i & sp.xMask];
      tempReal = (tempHigh + tempLow) / 2.0;
      if (tempReal < sp.lowest) {
        sp.lowestIdx = sp.i;
        sp.lowest = tempReal;
      }
    }
  } else if (price <= sp.lowest) {
    sp.lowestIdx = sp.today;
    sp.lowest = price;
  }
  /* A flat window answers the neutral position rather than dividing by
   * its own zero range. The band is the range against its own two
   * extremes, STOCH's test: a fixed constant answers "flat" for every
   * window of an instrument quoted below it (#253), and an exact test
   * divides a machine-flat window into noise (#107). At 0.5 the bar
   * contributes nothing and both recursions decay on their own
   * coefficients.
   */
  tempReal = sp.highest - sp.lowest;
  if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.highest) + Math.abs(sp.lowest)))) {
    ratio = (price - sp.lowest) / tempReal;
  } else {
    ratio = 0.5;
  }
  /* The listing's .33*2*(r-.5) + .67*Value1[1]. */
  sp.smoothed = fma(0.67, sp.smoothed, 0.33 * 2.0 * (ratio - 0.5));
  /* The clamp is what keeps atanh finite, and the CLAMPED smoothed is what
   * the next bar's smoothing reads -- the listing assigns it back to
   * Value1 rather than holding it for the transform alone.
   */
  if (sp.smoothed > 0.99) {
    sp.smoothed = 0.999;
  }
  if (sp.smoothed < -0.99) {
    sp.smoothed = -0.999;
  }
  fish = fma(0.5, Math.log((1.0 + sp.smoothed) / (1.0 - sp.smoothed)), 0.5 * sp.prevFish);
  sp.cur_outFisher = fish;
  /* The author's second plot is Fish[1]: the previous bar's smoothed,
   * which at the first output bar is the zero seed when no unstable
   * period was discarded, and the computed smoothed of the bar before it
   * when one was.
   */
  sp.cur_outTrigger = sp.prevFish;
  sp.prevFish = fish;
  sp.trailingIdx += 1;
  sp.today += 1;
}

function fisherOpenImpl(
  sp: FisherStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outFisher: Float64Array,
  outTrigger: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let price = 0;
  let highest = 0;
  let lowest = 0;
  let ratio = 0;
  let smoothed = 0;
  let fish = 0;
  let prevFish = 0;
  let tempReal = 0;
  let tempHigh = 0;
  let tempLow = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let unstablePeriod = 0;
  let nbInitialElementNeeded = 0;
  let today = 0;
  let trailingIdx = 0;
  let highestIdx = 0;
  let lowestIdx = 0;
  let i = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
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
  nbInitialElementNeeded = fisherLookbackPositional(optInTimePeriod, core);
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = optInTimePeriod - 1;
  unstablePeriod = nbInitialElementNeeded - lookbackTotal;
  /* John F. Ehlers, "Using The Fisher Transform", Stocks & Commodities
   * V.20:11 (November 2002), pp.40-42, the EasyLanguage listing in Figure 4.
   *
   * The bar's midpoint is located in its rolling n-bar channel, rescaled to
   * (-1, +1), smoothed, clamped, and passed through atanh. What the
   * transform buys is the tail: a channel position is close to uniformly
   * distributed, and the Fisher transform of a uniform variable is close to
   * normal, so an extreme reading is rare rather than routine and a turn is
   * a sharp corner rather than a drift.
   *
   * Both recursions start from the author's zero seed and decay at their own
   * coefficient -- 0.67 for the smoothing, 0.5 for the transform -- so the
   * first bars carry the seed rather than the series. That is what the
   * unstable period discards.
   */
  smoothed = 0.0;
  prevFish = 0.0;
  today = startIdx - unstablePeriod;
  trailingIdx = today - lookbackTotal;
  highestIdx = -1;
  highest = 0.0;
  lowestIdx = -1;
  lowest = 0.0;
  outIdx = 0;
  while (today <= endIdx) {
    /* The channel, over the midpoints rather than over the highs and the
     * lows separately: this indicator reads one series, which happens to be
     * (H+L)/2, so both extremes come from that same series. STOCH's shape,
     * with the midpoint recomputed on the rare rescan rather than held in a
     * buffer the caller would have to own.
     */
    price = (inHigh[today] + inLow[today]) / 2.0;
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      tempHigh = inHigh[highestIdx];
      tempLow = inLow[highestIdx];
      highest = (tempHigh + tempLow) / 2.0;
      i = highestIdx;
      while (++i <= today) {
        tempHigh = inHigh[i];
        tempLow = inLow[i];
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal > highest) {
          highestIdx = i;
          highest = tempReal;
        }
      }
    } else if (price >= highest) {
      highestIdx = today;
      highest = price;
    }
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      tempHigh = inHigh[lowestIdx];
      tempLow = inLow[lowestIdx];
      lowest = (tempHigh + tempLow) / 2.0;
      i = lowestIdx;
      while (++i <= today) {
        tempHigh = inHigh[i];
        tempLow = inLow[i];
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal < lowest) {
          lowestIdx = i;
          lowest = tempReal;
        }
      }
    } else if (price <= lowest) {
      lowestIdx = today;
      lowest = price;
    }
    /* A flat window answers the neutral position rather than dividing by
     * its own zero range. The band is the range against its own two
     * extremes, STOCH's test: a fixed constant answers "flat" for every
     * window of an instrument quoted below it (#253), and an exact test
     * divides a machine-flat window into noise (#107). At 0.5 the bar
     * contributes nothing and both recursions decay on their own
     * coefficients.
     */
    tempReal = highest - lowest;
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest)))) {
      ratio = (price - lowest) / tempReal;
    } else {
      ratio = 0.5;
    }
    /* The listing's .33*2*(r-.5) + .67*Value1[1]. */
    smoothed = fma(0.67, smoothed, 0.33 * 2.0 * (ratio - 0.5));
    /* The clamp is what keeps atanh finite, and the CLAMPED smoothed is what
     * the next bar's smoothing reads -- the listing assigns it back to
     * Value1 rather than holding it for the transform alone.
     */
    if (smoothed > 0.99) {
      smoothed = 0.999;
    }
    if (smoothed < -0.99) {
      smoothed = -0.999;
    }
    fish = fma(0.5, Math.log((1.0 + smoothed) / (1.0 - smoothed)), 0.5 * prevFish);
    if (today >= startIdx) {
      outFisher[((outIdx * outStride) | 0)] = fish;
      /* The author's second plot is Fish[1]: the previous bar's smoothed,
       * which at the first output bar is the zero seed when no unstable
       * period was discarded, and the computed smoothed of the bar before it
       * when one was.
       */
      outTrigger[((outIdx * outStride) | 0)] = prevFish;
      outIdx = outIdx + 1;
    }
    prevFish = fish;
    trailingIdx += 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capX = today - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inHigh = new Float64Array(physX);
  const capX_inLow = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inHigh[fillJ & (physX - 1)] = inHigh[fillJ];
    capX_inLow[fillJ & (physX - 1)] = inLow[fillJ];
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.highest = highest;
  sp.lowest = lowest;
  sp.smoothed = smoothed;
  sp.prevFish = prevFish;
  sp.trailingIdx = trailingIdx;
  sp.highestIdx = highestIdx;
  sp.lowestIdx = lowestIdx;
  sp.i = i;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inHigh = capX_inHigh;
  sp.x_inLow = capX_inLow;
  sp.cur_outFisher = outFisher[(outNBElement.value - 1) * outStride];
  sp.cur_outTrigger = outTrigger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function fisherOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outFisher: Float64Array,
  outTrigger: Float64Array,
): FisherStream {
  const sp = FisherStream.of(core);
  const retCode = fisherOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, outFisher, outTrigger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FISHER openAndFill', inHigh.length, startIdx, fisherLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && fisherLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('FISHER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('FISHER openAndFill', retCode);
}

/** @internal */
export function fisherOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): FisherStream {
  const sp = FisherStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outFisher = new Float64Array(1);
  const sink_outTrigger = new Float64Array(1);
  const retCode = fisherOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outFisher, sink_outTrigger, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FISHER open', inHigh.length, startIdx, fisherLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && fisherLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('FISHER open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('FISHER open', retCode);
}

/** @internal */
export function fisherOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): FisherStream {
  optInTimePeriod = requireInt32('FISHER open', 'timePeriod', optInTimePeriod);
  requireArgument('FISHER open', 'prices.high', inHigh);
  requireHistory('FISHER open', 'prices.high', inHigh.length);
  requireArgument('FISHER open', 'prices.low', inLow);
  requireHistoryLength('FISHER open', 'prices.low', inLow.length, inHigh.length);
  return fisherOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTimePeriod);
}

/** @internal */
export function fisherOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outFisher: Float64Array,
  outTrigger: Float64Array,
  core: Core = Core.DEFAULT,
): FisherStream {
  optInTimePeriod = requireInt32('FISHER openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('FISHER openAndFill', 'prices.high', inHigh);
  requireHistory('FISHER openAndFill', 'prices.high', inHigh.length);
  requireArgument('FISHER openAndFill', 'prices.low', inLow);
  const guardLookback = fisherLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('FISHER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('FISHER openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('FISHER openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('FISHER openAndFill', 'outFisher', outFisher, guardOutLen, Float64Array);
  requireOutput('FISHER openAndFill', 'outTrigger', outTrigger, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outFisher.buffer === inHighF64.buffer && outFisher.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('FISHER openAndFill', 'outFisher', 'prices.high');
  }
  if (outFisher.buffer === inLowF64.buffer && outFisher.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('FISHER openAndFill', 'outFisher', 'prices.low');
  }
  if (outTrigger.buffer === inHighF64.buffer && outTrigger.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('FISHER openAndFill', 'outTrigger', 'prices.high');
  }
  if (outTrigger.buffer === inLowF64.buffer && outTrigger.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('FISHER openAndFill', 'outTrigger', 'prices.low');
  }
  if (outFisher.buffer === outTrigger.buffer && outFisher.byteOffset === outTrigger.byteOffset) {
    throw sharedMemory('FISHER openAndFill', 'outFisher', 'outTrigger');
  }
  if (guardOutLen > 0 && overlaps(outFisher, inHighF64)) {
    throw sharedMemory('FISHER openAndFill', 'outFisher', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outFisher, inLowF64)) {
    throw sharedMemory('FISHER openAndFill', 'outFisher', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outTrigger, inHighF64)) {
    throw sharedMemory('FISHER openAndFill', 'outTrigger', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outTrigger, inLowF64)) {
    throw sharedMemory('FISHER openAndFill', 'outTrigger', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outFisher, outTrigger)) {
    throw sharedMemory('FISHER openAndFill', 'outFisher', 'outTrigger');
  }
  return fisherOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outFisher, outTrigger);
}

/**
 * Opens a live FISHER stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link fisher} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FisherOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `fisherLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { fisherOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = fisherOpen({ high, low }, { timePeriod: 10 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function fisherOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FisherOptions): FisherStream {
  requireArgument('FISHER open', 'prices', prices);
  const o = fisherOptionsOf('FISHER open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('FISHER open', o.core);
  return fisherOpenPositional(prices.high, prices.low, optInTimePeriod, core);
}

/**
 * {@link fisherOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link fisher}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link FisherOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link fisher} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `fisherLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { fisherOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outFisher,
 *   outTrigger,
 * } = fisherOpenAndFill({ high, low }, { timePeriod: 10 });
 * // outFisher[k] is the value at bar begIdx + k
 * ```
 */
export function fisherOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FisherOptions): FisherResult & { stream: FisherStream } {
  requireArgument('FISHER openAndFill', 'prices', prices);
  const o = fisherOptionsOf('FISHER openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('FISHER openAndFill', o.core);
  const capacity = fillCapacity(fisherLookbackPositional(optInTimePeriod, core), prices.high, prices.low);
  const outFisher = o.outFisher === undefined ? new Float64Array(capacity) : o.outFisher;
  const outTrigger = o.outTrigger === undefined ? new Float64Array(capacity) : o.outTrigger;
  const stream = fisherOpenAndFillPositional(prices.high, prices.low, optInTimePeriod, outFisher, outTrigger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outFisher: range.count === outFisher.length ? outFisher : outFisher.subarray(0, range.count), outTrigger: range.count === outTrigger.length ? outTrigger : outTrigger.subarray(0, range.count) };
}
