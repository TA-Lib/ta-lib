// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  080926 MF,CC Explicit no-smoothing copy at a period of 1.
 *  081026 MF,CC Fold the internal variant into EMA (issue #183).
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC Fix #690. Faster: each output from the one two bars back.
 *  123026 MF,CC Faster in TypeScript: the same doubles without an emulated fma.
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, emaLookbackPositional, emaOptionsOf } from '../shared/ema.ts';
import type { EmaOptions, EmaResult, emaLookback } from '../shared/ema.ts';

/* Using ema_ALT2 for TA_ALT={BATCH,TS} */

/** @internal */
export function emaImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let prevMA = 0;
  let emaBeta2 = 0;
  let backMA = 0;
  let emaK = 0;
  let held = 0;
  let emaBackK = 0;
  let emaBeta = 0;
  let tempReal = 0;
  let tempK = 0;
  let newMA = 0;
  let betaHigh = 0;
  let betaLow = 0;
  let limit = 0;
  let margin = 0;
  let gridAvg = 0;
  let gridIn = 0;
  let bar0 = 0;
  let bar1 = 0;
  let avg0 = 0;
  let avg1 = 0;
  let high0 = 0;
  let high1 = 0;
  let low0 = 0;
  let low1 = 0;
  let in0 = 0;
  let in1 = 0;
  let inHigh = 0;
  let part = 0;
  let avgHigh0 = 0;
  let avgHigh1 = 0;
  let avgLow0 = 0;
  let avgLow1 = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let shortBeta = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = emaLookbackPositional(optInTimePeriod, core);
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  emaBeta2 = emaBeta * emaBeta;
  emaBackK = 1.0 - emaBeta2;
  emaK = emaBackK / (1.0 + emaBeta);
  emaBackK = emaBackK - emaK;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod === 1) {
    outBegIdx.value = startIdx;
    outIdx = 0;
    today = startIdx;
    if (today <= endIdx) {
      const _wn = endIdx - today + 1;
      const _w1_0 = outIdx;
      const _w0_0 = today;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
        outReal[(_w1_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0];
        outReal[(_w1_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0];
        outReal[(_w1_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
      }
      outIdx += _wn;
      today += _wn;
    }
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevMA = inReal[0];
    today = 1;
  } else {
    today = startIdx - lookbackTotal;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += inReal[today++];
    }
    prevMA = tempReal / optInTimePeriod;
  }
  held = emaBeta * prevMA;
  backMA = emaBeta * 0.0;
  while (today <= startIdx) {
    tempReal = inReal[today++];
    tempK = emaK * tempReal;
    newMA = held + tempK;
    held = emaBackK * tempReal;
    {
      const _a: number = emaBeta2, _b: number = backMA, _c: number = newMA;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      newMA = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    backMA = prevMA;
    prevMA = newMA;
  }
  outReal[0] = prevMA;
  outIdx = 1;
  /* The inner loop below finds fma's double without an fma. Everything sits on
   * a grid set by `limit`, a power of two about 16 times the average: beta2 and
   * the average split into a high part, whose product and sum high0 are exact,
   * and a rest low0, whose own rounding stays under half of `margin`: split the
   * rounded average, because a low0 passed on unrounded grows every pair. When
   * low0 - margin and low0 + margin round high0 to one double, that is fma's.
   * Otherwise nothing of the pair is kept, and the fma loop takes it and sets
   * the grid again.
   * Keep each product there in a statement of its own: one written inside a
   * sum is turned back into an fma.
   */
  betaHigh = emaBeta2 + 201326592.0 - 201326592.0;
  betaLow = emaBeta2 - betaHigh;
  /* Here beta2 has so few bits that results often land halfway between two
   * doubles, which only fma settles.
   */
  shortBeta = +(optInTimePeriod === 3 || optInTimePeriod === 7 || optInTimePeriod === 15);
  while (today < endIdx) {
    tempReal = inReal[today];
    tempK = emaK * tempReal;
    {
      const _a: number = emaBeta2, _b: number = backMA, _c: number = held + tempK;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      backMA = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    held = emaBackK * tempReal;
    tempReal = inReal[today + 1];
    tempK = emaK * tempReal;
    {
      const _a: number = emaBeta2, _b: number = prevMA, _c: number = held + tempK;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevMA = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    held = emaBackK * tempReal;
    outReal[outIdx] = backMA;
    outReal[outIdx + 1] = prevMA;
    outIdx += 2;
    today += 2;
    /* 16 times the power of two at or below prevMA (Rump). */
    limit = 4503599627370497.0 * Math.abs(prevMA);
    part = limit * 0.9999999999999999;
    limit = 16.0 * (limit - part);
    if (shortBeta !== 0 || !(limit > 1e-270 && Math.abs(backMA) < limit)) {
      continue;
    }
    gridAvg = limit * 201326592.0;
    gridIn = limit * 6.0;
    margin = limit * 2.6469779601696886e-23;
    avgHigh0 = backMA + gridAvg - gridAvg;
    avgLow0 = backMA - avgHigh0;
    avgHigh1 = prevMA + gridAvg - gridAvg;
    avgLow1 = prevMA - avgHigh1;
    while (today < endIdx) {
      bar0 = inReal[today];
      bar1 = inReal[today + 1];
      in0 = emaK * bar0;
      in0 = held + in0;
      inHigh = in0 + gridIn - gridIn;
      high0 = betaHigh * avgHigh0;
      high0 = high0 + inHigh;
      low0 = betaLow * avgHigh0;
      low0 = low0 + (in0 - inHigh);
      part = emaBeta2 * avgLow0;
      low0 = low0 + part;
      in1 = emaK * bar1;
      tempK = emaBackK * bar0;
      in1 = tempK + in1;
      inHigh = in1 + gridIn - gridIn;
      high1 = betaHigh * avgHigh1;
      high1 = high1 + inHigh;
      low1 = betaLow * avgHigh1;
      low1 = low1 + (in1 - inHigh);
      part = emaBeta2 * avgLow1;
      low1 = low1 + part;
      avg0 = high0 + (low0 - margin);
      avg1 = high1 + (low1 - margin);
      if (!(high0 < limit && high0 > -limit && high1 < limit && high1 > -limit) || high0 + (low0 + margin) !== avg0 || high1 + (low1 + margin) !== avg1) {
        break;
      }
      held = emaBackK * bar1;
      part = high0 + low0;
      avgHigh0 = part + gridAvg - gridAvg;
      avgLow0 = avg0 - avgHigh0;
      part = high1 + low1;
      avgHigh1 = part + gridAvg - gridAvg;
      avgLow1 = avg1 - avgHigh1;
      backMA = avg0;
      prevMA = avg1;
      outReal[outIdx] = avg0;
      outReal[outIdx + 1] = avg1;
      outIdx += 2;
      today += 2;
    }
  }
  if (today <= endIdx) {
    tempK = emaK * inReal[today];
    outReal[outIdx++] = fma(emaBeta2, backMA, held + tempK);
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function emaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('EMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('EMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('EMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('EMA', startIdx, endIdx);
  }
  const guardLookback = emaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('EMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('EMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('EMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('EMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = emaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('EMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Exponential moving average that weights recent prices more heavily via a
 * recursive smoothing factor. A core building block seeding or composing many
 * other indicators. Reacts faster than SMA; price above/below EMA suggests up/down
 * trend.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ema](https://ta-lib.org/functions/ema).
 *
 * **Notes**
 * - A period of 1 performs no smoothing: the output is a copy of the input.
 *   Allowed since 0.6.5 (issues #48/#59).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link emaLookback} is a success with empty outputs.
 *
 * @param real - price/data series to smooth.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link EmaOptions}.
 * @returns `begIdx` and the values; see {@link EmaResult}. Each output is a view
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
 * import { ema } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ema(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`dema`](https://ta-lib.org/functions/dema)
 * @see [`tema`](https://ta-lib.org/functions/tema)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`t3`](https://ta-lib.org/functions/t3)
 */
export function ema(real: ArrayLike<number>, options?: EmaOptions): EmaResult {
  const o = emaOptionsOf('EMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('EMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('EMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('EMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('EMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('EMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('EMA', startIdx, endIdx);
  }
  const guardLookback = emaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('EMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('EMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('EMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('EMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = emaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('EMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
