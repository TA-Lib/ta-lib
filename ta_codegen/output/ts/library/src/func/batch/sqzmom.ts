// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100826 KL,CC  Creation (#488).
 *  101126 MF,CC  Reject factors out of order (#488).
 *  101126 MF,CC  DEV in one loop instead of three calls (#488).
 *  101126 MF,CC  Both bands from one rounded deviation, as bbands (#488).
 *  101126 MF,CC  One Keltner centre for both loops (#543).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { linearregLookbackPositional } from '../shared/linearreg.ts';
import { linearregPositional } from '../batch/linearreg.ts';
import { midpricePositional } from '../batch/midprice.ts';
import { smaPositional } from '../batch/sma.ts';
import { stddevPositional } from '../batch/stddev.ts';
import { trangePositional } from '../batch/trange.ts';
import { PARAM_RANGES, sqzmomLookbackPositional, sqzmomOptionsOf } from '../shared/sqzmom.ts';
import type { SqzmomOptions, SqzmomResult, sqzmomLookback } from '../shared/sqzmom.ts';

let sqzmom_tempDev_slot: Float64Array | null = null;
let sqzmom_tempKCM_slot: Float64Array | null = null;
let sqzmom_tempMid_slot: Float64Array | null = null;
let sqzmom_tempSD_slot: Float64Array | null = null;
let sqzmom_tempWork_slot: Float64Array | null = null;

/** @internal */
export function sqzmomImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMomentum: Float64Array,
  outSqueeze: Int32Array,
): RetCode {
  let lookbackTotal = 0;
  let stageLookback = 0;
  let stageIdx = 0;
  let stageLen = 0;
  let i = 0;
  let n = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  const kcmNb = new MInteger();
  const sdNb = new MInteger();
  let kcmShift = 0;
  let tempDev!: Float64Array;
  let tempWork!: Float64Array;
  let tempKCM!: Float64Array;
  let tempMid!: Float64Array;
  let tempSD!: Float64Array;
  let dev = 0;
  let up = 0;
  let lo = 0;
  let centre = 0;
  let band = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInBBPeriod === Core.INTEGER_DEFAULT) {
    optInBBPeriod = 20;
  } else if (optInBBPeriod < 2 || optInBBPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 2.0;
  } else if ((optInNbDev = +optInNbDev, !(optInNbDev >= 0e0 && optInNbDev <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInKCPeriod === Core.INTEGER_DEFAULT) {
    optInKCPeriod = 20;
  } else if (optInKCPeriod < 2 || optInKCPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFactorWide === Core.REAL_DEFAULT) {
    optInFactorWide = 2.0;
  } else if ((optInFactorWide = +optInFactorWide, !(optInFactorWide >= 0e0 && optInFactorWide <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInFactorNormal === Core.REAL_DEFAULT) {
    optInFactorNormal = 1.5;
  } else if ((optInFactorNormal = +optInFactorNormal, !(optInFactorNormal >= 0e0 && optInFactorNormal <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInFactorNarrow === Core.REAL_DEFAULT) {
    optInFactorNarrow = 1.0;
  } else if ((optInFactorNarrow = +optInFactorNarrow, !(optInFactorNarrow >= 0e0 && optInFactorNarrow <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  /* Each rolling statistic is a call to the shipped function, so it carries
   * that function's own arithmetic bit for bit:
   *
   *   BBU, BBL = sma(close, b) +/- nbdev * stddev(close, b, 1.0)
   *   KCM      = sma(close, k)
   *   BAND     = sma(trange(high,low,close), k)      the simple mean of TR
   *   DMID     = midprice(high, low, k)
   *   DEV      = close - (DMID + KCM)/2
   *   momentum = linearreg(DEV, k)
   *
   * A composed sub-call cannot be handed an MA-type constant, so the bands
   * are the sma + stddev pair and not a bbands call.
   *
   * Two chains need their input one window earlier than the first output bar:
   * sma(k) over TR, and linearreg(k) over DEV. Both windows are k-1 long, so
   * one staged range serves both.
   */
  /* A channel wider than the one it should nest in breaks the ladder: a bar
   * could then be inside "narrow" and outside "normal". Ties are allowed, and
   * wide == normal is the classic on/off/none squeeze.
   */
  if (optInFactorNormal > optInFactorWide || optInFactorNarrow > optInFactorNormal) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core);
  if (lookbackTotal > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  n = endIdx - startIdx + 1;
  stageLookback = linearregLookbackPositional(optInKCPeriod, core);
  stageIdx = startIdx - stageLookback;
  stageLen = n + stageLookback;
  tempDev = scratchF64(sqzmom_tempDev_slot, stageLen);
  sqzmom_tempDev_slot = null;
  tempWork = scratchF64(sqzmom_tempWork_slot, stageLen);
  sqzmom_tempWork_slot = null;
  tempKCM = scratchF64(sqzmom_tempKCM_slot, stageLen);
  sqzmom_tempKCM_slot = null;
  tempMid = scratchF64(sqzmom_tempMid_slot, n);
  sqzmom_tempMid_slot = null;
  tempSD = scratchF64(sqzmom_tempSD_slot, n);
  sqzmom_tempSD_slot = null;
  /* The momentum anchor: the Donchian midpoint and the Keltner centre, averaged.
   * midprice is bit-identical to donchian's middle band.
   */
  const _xr0 = midpricePositional(stageIdx, endIdx, inHigh, inLow, optInKCPeriod, tempDev, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  const _xr1 = smaPositional(stageIdx, endIdx, inClose, optInKCPeriod, tempKCM, core);
  tempBegIdx.value = _xr1.begIdx;
  kcmNb.value = _xr1.count;
  /* DEV, over the staged range. The close is read at the index midprice
   * reported for the range, which is what lets this loop stream: keep
   * outBegIdx as midprice's receiver, and reuse it for no call above here.
   */
  for (i = 0; i < stageLen; i += 1) {
    tempDev[i] = inClose[outBegIdx.value + i] - (tempDev[i] + tempKCM[i]) / 2.0;
  }
  /* The compression band: the simple mean of the true range, not an ATR.
   * trange's own lookback is 1, and stageIdx is at least 1 because the
   * compression chain alone puts lookbackTotal at k or more.
   */
  const _xr2 = trangePositional(stageIdx, endIdx, inHigh, inLow, inClose, tempWork, core);
  tempBegIdx.value = _xr2.begIdx;
  tempNbElement.value = _xr2.count;
  const _xr3 = smaPositional(0, stageLen - 1, tempWork, optInKCPeriod, tempWork, core);
  tempBegIdx.value = _xr3.begIdx;
  tempNbElement.value = _xr3.count;
  const _xr4 = smaPositional(startIdx, endIdx, inClose, optInBBPeriod, tempMid, core);
  tempBegIdx.value = _xr4.begIdx;
  tempNbElement.value = _xr4.count;
  const _xr5 = stddevPositional(startIdx, endIdx, inClose, optInBBPeriod, 1.0, tempSD, core);
  tempBegIdx.value = _xr5.begIdx;
  sdNb.value = _xr5.count;
  /* The centre is staged one regression window early; the shift puts it on
   * the bar the bands are on.
   */
  kcmShift = kcmNb.value - sdNb.value;
  /* LAST of the calls, because it is the first to write a caller buffer. Every
   * read of high, low and close is above it, so an output aliased onto one of
   * them -- which the abstract layer tests on purpose -- is still intact when it
   * is read.
   *
   * The regression window closes on the first output bar, so entering it at 0 of
   * the staged range puts its first fitted value on startIdx.
   */
  const _xr6 = linearregPositional(0, stageLen - 1, tempDev, optInKCPeriod, outMomentum, core);
  tempBegIdx.value = _xr6.begIdx;
  tempNbElement.value = _xr6.count;
  /* The ordinal. Every comparison is strict: a band exactly on a channel
   * edge is not inside that channel and not outside it either.
   *
   * Keep the deviation a rounded product added to and subtracted from the
   * middle band, as bbands does. Written as one expression per band, the
   * upper one contracts into a fused multiply-add and the lower one cannot,
   * and a band within one ulp of an edge then changes level.
   */
  for (i = 0; i < n; i += 1) {
    dev = tempSD[i] * optInNbDev;
    up = tempMid[i] + dev;
    lo = tempMid[i] - dev;
    centre = tempKCM[i + kcmShift];
    band = tempWork[i];
    if (lo > centre - optInFactorNarrow * band && up < centre + optInFactorNarrow * band) {
      outSqueeze[i] = 3;
    } else if (lo > centre - optInFactorNormal * band && up < centre + optInFactorNormal * band) {
      outSqueeze[i] = 2;
    } else if (lo > centre - optInFactorWide * band && up < centre + optInFactorWide * band) {
      outSqueeze[i] = 1;
    } else if (lo < centre - optInFactorWide * band && up > centre + optInFactorWide * band) {
      outSqueeze[i] = -1;
    } else {
      outSqueeze[i] = 0;
    }
  }
  sqzmom_tempDev_slot = keepScratch(sqzmom_tempDev_slot, tempDev);
  sqzmom_tempWork_slot = keepScratch(sqzmom_tempWork_slot, tempWork);
  sqzmom_tempKCM_slot = keepScratch(sqzmom_tempKCM_slot, tempKCM);
  sqzmom_tempMid_slot = keepScratch(sqzmom_tempMid_slot, tempMid);
  sqzmom_tempSD_slot = keepScratch(sqzmom_tempSD_slot, tempSD);
  outBegIdx.value = startIdx;
  outNBElement.value = n;
  return RetCode.SUCCESS;
}

/** @internal */
export function sqzmomPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInBBPeriod: number,
  optInNbDev: number,
  optInKCPeriod: number,
  optInFactorWide: number,
  optInFactorNormal: number,
  optInFactorNarrow: number,
  outMomentum: Float64Array,
  outSqueeze: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SQZMOM', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SQZMOM', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInBBPeriod !== 'number' || (optInBBPeriod | 0) !== optInBBPeriod) {
    optInBBPeriod = requireInt32('SQZMOM', 'bbPeriod', optInBBPeriod);
  }
  if (optInBBPeriod === 0) {
    optInBBPeriod = 0;
  }
  if (typeof optInNbDev !== 'number') {
    optInNbDev = requireReal('SQZMOM', 'nbDev', optInNbDev);
  }
  if (typeof optInKCPeriod !== 'number' || (optInKCPeriod | 0) !== optInKCPeriod) {
    optInKCPeriod = requireInt32('SQZMOM', 'kcPeriod', optInKCPeriod);
  }
  if (optInKCPeriod === 0) {
    optInKCPeriod = 0;
  }
  if (typeof optInFactorWide !== 'number') {
    optInFactorWide = requireReal('SQZMOM', 'factorWide', optInFactorWide);
  }
  if (typeof optInFactorNormal !== 'number') {
    optInFactorNormal = requireReal('SQZMOM', 'factorNormal', optInFactorNormal);
  }
  if (typeof optInFactorNarrow !== 'number') {
    optInFactorNarrow = requireReal('SQZMOM', 'factorNarrow', optInFactorNarrow);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SQZMOM', startIdx, endIdx);
  }
  const guardLookback = sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core);
  if (guardLookback < 0) {
    throw rejectedParams('SQZMOM', PARAM_RANGES, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SQZMOM', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SQZMOM', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('SQZMOM', 'prices.close', inClose, guardInLen);
  }
  if (!(outMomentum instanceof Float64Array && outMomentum.length >= guardOutLen && outMomentum.length > 0 && Number.isInteger(outMomentum.length))) {
    requireOutput('SQZMOM', 'outMomentum', outMomentum, guardOutLen, Float64Array);
  }
  if (!(outSqueeze instanceof Int32Array && outSqueeze.length >= guardOutLen && outSqueeze.length > 0 && Number.isInteger(outSqueeze.length))) {
    requireOutput('SQZMOM', 'outSqueeze', outSqueeze, guardOutLen, Int32Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outMomentum !== inHighF64 && overlaps(outMomentum, inHighF64)) {
    if (overlapsPartly(outMomentum, inHighF64)) {
      throw sharedMemory('SQZMOM', 'outMomentum', 'prices.high');
    }
    inHighBody = outMomentum;
  }
  if (outMomentum !== inLowF64 && overlaps(outMomentum, inLowF64)) {
    if (overlapsPartly(outMomentum, inLowF64)) {
      throw sharedMemory('SQZMOM', 'outMomentum', 'prices.low');
    }
    inLowBody = outMomentum;
  }
  if (outMomentum !== inCloseF64 && overlaps(outMomentum, inCloseF64)) {
    if (overlapsPartly(outMomentum, inCloseF64)) {
      throw sharedMemory('SQZMOM', 'outMomentum', 'prices.close');
    }
    inCloseBody = outMomentum;
  }
  if (overlaps(outSqueeze, inHighF64)) {
    throw sharedMemory('SQZMOM', 'outSqueeze', 'prices.high');
  }
  if (overlaps(outSqueeze, inLowF64)) {
    throw sharedMemory('SQZMOM', 'outSqueeze', 'prices.low');
  }
  if (overlaps(outSqueeze, inCloseF64)) {
    throw sharedMemory('SQZMOM', 'outSqueeze', 'prices.close');
  }
  if (overlaps(outMomentum, outSqueeze)) {
    throw sharedMemory('SQZMOM', 'outMomentum', 'outSqueeze');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sqzmomImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, outBegIdx, outNBElement, outMomentum, outSqueeze);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SQZMOM', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * John Carter's TTM Squeeze, in the form LazyBear published on TradingView in 2014.
 * Volatility compression is read by comparing the Bollinger Bands against a
 * Keltner Channel: when the bands sit inside the channel the market is coiled, and
 * when they push outside it the coil has released. LazyBear replaced Carter's
 * simple momentum with a linear regression of the close against a Donchian/SMA
 * anchor, which is the histogram that StockCharts, ta4j and trading-signals
 * compute, and pandas-ta with `lazybear=True`. "Squeeze Pro" tests the bands
 * against three Keltner widths instead of one, so compression becomes a level
 * rather than a boolean. `outSqueeze` carries that level: 3, 2 and 1 for the
 * narrow, normal and wide channels, -1 once the bands are outside the wide
 * channel, and 0 in between. The classic squeeze-on flag is `outSqueeze >= 2`, and
 * with `wide == normal` the three states are exactly LazyBear's on / off / none.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sqzmom](https://ta-lib.org/functions/sqzmom).
 *
 * **Notes**
 * - `BAND` is the simple mean of the true range over `k` bars, not an ATR: no
 *   Wilder smoothing, and so no unstable period anywhere in this function.
 * - The anchor is written three ways across the sources — `avg(avg(HH,LL), SMA)`,
 *   `((HH+LL)/2 + SMA)/2` and `0.25*(HH+LL) + 0.5*SMA`. All three give the same
 *   double, because scaling by a power of two is exact.
 * - The three channels share a centre and `BAND >= 0`, so they nest: inside the
 *   narrow one implies inside the normal one implies inside the wide one. The
 *   ordinal is therefore monotone, and the factors are required only to be ordered
 *   `wide >= normal >= narrow >= 0`, not strictly. Factors out of that order are
 *   rejected with `TA_BAD_PARAM`.
 * - The momentum window is the Keltner period, as in LazyBear's script, pandas and
 *   trading-signals.
 * - The three chains that feed the outputs do not reach their first value
 *   together. The first output bar is the latest of them, so where `b` is much
 *   larger than `k` the momentum exists before the state does and is still
 *   withheld until both do. pandas emits the earlier momentum; a capture compared
 *   against it must start at the later bar.
 *
 * `outMomentum[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link sqzmomLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Closing price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SqzmomOptions}.
 * @returns `begIdx` and the values; see {@link SqzmomResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type, two buffers sharing memory or a buffer sharing memory with a
 *   `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { sqzmom } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outMomentum, outSqueeze } = sqzmom({ high, low, close }, {
 *   bbPeriod: 20,
 *   nbDev: 2,
 *   kcPeriod: 20,
 *   factorWide: 2,
 *   factorNormal: 1.5,
 *   factorNarrow: 1,
 * });
 * console.log(outMomentum.length + ' values from bar ' + begIdx + ':');
 * console.log('outMomentum = [' + outMomentum[0]?.toFixed(4) + ', ..., ' + outMomentum[outMomentum.length - 1]?.toFixed(4) + ']');
 * console.log('outSqueeze = [' + outSqueeze[0] + ', ..., ' + outSqueeze[outSqueeze.length - 1] + ']');
 * ```
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 * @see [`kc`](https://ta-lib.org/functions/kc)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 * @see [`midprice`](https://ta-lib.org/functions/midprice)
 * @see [`linearreg`](https://ta-lib.org/functions/linearreg)
 */
export function sqzmom(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SqzmomOptions): SqzmomResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('SQZMOM', 'prices', prices);
  }
  const o = sqzmomOptionsOf('SQZMOM', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('SQZMOM', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('SQZMOM', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('SQZMOM', 'prices.close', prices.close);
    }
  }
  let optInBBPeriod = orDefault(o.bbPeriod, Core.INTEGER_DEFAULT);
  let optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  let optInKCPeriod = orDefault(o.kcPeriod, Core.INTEGER_DEFAULT);
  let optInFactorWide = orDefault(o.factorWide, Core.REAL_DEFAULT);
  let optInFactorNormal = orDefault(o.factorNormal, Core.REAL_DEFAULT);
  let optInFactorNarrow = orDefault(o.factorNarrow, Core.REAL_DEFAULT);
  const core = coreOf('SQZMOM', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outMomentumArg = o.outMomentum;
  const outSqueezeArg = o.outSqueeze;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SQZMOM', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SQZMOM', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInBBPeriod !== 'number' || (optInBBPeriod | 0) !== optInBBPeriod) {
    optInBBPeriod = requireInt32('SQZMOM', 'bbPeriod', optInBBPeriod);
  }
  if (optInBBPeriod === 0) {
    optInBBPeriod = 0;
  }
  if (typeof optInNbDev !== 'number') {
    optInNbDev = requireReal('SQZMOM', 'nbDev', optInNbDev);
  }
  if (typeof optInKCPeriod !== 'number' || (optInKCPeriod | 0) !== optInKCPeriod) {
    optInKCPeriod = requireInt32('SQZMOM', 'kcPeriod', optInKCPeriod);
  }
  if (optInKCPeriod === 0) {
    optInKCPeriod = 0;
  }
  if (typeof optInFactorWide !== 'number') {
    optInFactorWide = requireReal('SQZMOM', 'factorWide', optInFactorWide);
  }
  if (typeof optInFactorNormal !== 'number') {
    optInFactorNormal = requireReal('SQZMOM', 'factorNormal', optInFactorNormal);
  }
  if (typeof optInFactorNarrow !== 'number') {
    optInFactorNarrow = requireReal('SQZMOM', 'factorNarrow', optInFactorNarrow);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SQZMOM', startIdx, endIdx);
  }
  const guardLookback = sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core);
  if (guardLookback < 0) {
    throw rejectedParams('SQZMOM', PARAM_RANGES, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SQZMOM', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SQZMOM', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('SQZMOM', 'prices.close', inClose, guardInLen);
  }
  if (outMomentumArg !== undefined && !(outMomentumArg instanceof Float64Array && outMomentumArg.length >= guardOutLen && outMomentumArg.length > 0 && Number.isInteger(outMomentumArg.length))) {
    requireOutput('SQZMOM', 'outMomentum', outMomentumArg, guardOutLen, Float64Array);
  }
  if (outSqueezeArg !== undefined && !(outSqueezeArg instanceof Int32Array && outSqueezeArg.length >= guardOutLen && outSqueezeArg.length > 0 && Number.isInteger(outSqueezeArg.length))) {
    requireOutput('SQZMOM', 'outSqueeze', outSqueezeArg, guardOutLen, Int32Array);
  }
  const outMomentum = outMomentumArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMomentumArg;
  const outSqueeze = outSqueezeArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outSqueezeArg;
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outMomentumArg !== undefined && inHighF64 === inHigh && outMomentum !== inHighF64 && overlaps(outMomentum, inHighF64)) {
    if (overlapsPartly(outMomentum, inHighF64)) {
      throw sharedMemory('SQZMOM', 'outMomentum', 'prices.high');
    }
    inHighBody = outMomentum;
  }
  if (outMomentumArg !== undefined && inLowF64 === inLow && outMomentum !== inLowF64 && overlaps(outMomentum, inLowF64)) {
    if (overlapsPartly(outMomentum, inLowF64)) {
      throw sharedMemory('SQZMOM', 'outMomentum', 'prices.low');
    }
    inLowBody = outMomentum;
  }
  if (outMomentumArg !== undefined && inCloseF64 === inClose && outMomentum !== inCloseF64 && overlaps(outMomentum, inCloseF64)) {
    if (overlapsPartly(outMomentum, inCloseF64)) {
      throw sharedMemory('SQZMOM', 'outMomentum', 'prices.close');
    }
    inCloseBody = outMomentum;
  }
  if (outSqueezeArg !== undefined && inHighF64 === inHigh && overlaps(outSqueeze, inHighF64)) {
    throw sharedMemory('SQZMOM', 'outSqueeze', 'prices.high');
  }
  if (outSqueezeArg !== undefined && inLowF64 === inLow && overlaps(outSqueeze, inLowF64)) {
    throw sharedMemory('SQZMOM', 'outSqueeze', 'prices.low');
  }
  if (outSqueezeArg !== undefined && inCloseF64 === inClose && overlaps(outSqueeze, inCloseF64)) {
    throw sharedMemory('SQZMOM', 'outSqueeze', 'prices.close');
  }
  if (outMomentumArg !== undefined && outSqueezeArg !== undefined && overlaps(outMomentum, outSqueeze)) {
    throw sharedMemory('SQZMOM', 'outMomentum', 'outSqueeze');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sqzmomImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, outBegIdx, outNBElement, outMomentum, outSqueeze);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SQZMOM', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMomentum: count === outMomentum.length ? outMomentum : outMomentum.subarray(0, count), outSqueeze: count === outSqueeze.length ? outSqueeze : outSqueeze.subarray(0, count) };
}
