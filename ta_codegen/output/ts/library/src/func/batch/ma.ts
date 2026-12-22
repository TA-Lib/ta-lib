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
 *  022203 MF   Add MAMA
 *  040503 MF   Add T3
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  111603 MF   Allow period of 1. Just copy input into output.
 *  060907 MF   Use TA_SMA/TA_EMA instead of internal implementation.
 *  072226 MF,CC Add HMA (issue #139).
 *  072426 MF,CC TA_MAType_DISABLED: period-independent identity copy (issue #93).
 *  090426 MF,CC Add ZLEMA (issue #347).
 *  090426 MF,CC Add RMA (issue #348).
 *  092926 MF,CC Add VIDYA (issue #474).
 *  092926 MF,CC Add ALMA (issue #475).
 *  101926 MF,CC MAMA: FAMA goes to a scratch buffer (issue #552).
 *  112326 MF,CC Add SSF (issue #609).
 *  122226 MF,CC Add USF (issue #752).
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { almaPositional } from '../batch/alma.ts';
import { demaPositional } from '../batch/dema.ts';
import { emaPositional } from '../batch/ema.ts';
import { hmaPositional } from '../batch/hma.ts';
import { kamaPositional } from '../batch/kama.ts';
import { mamaPositional } from '../batch/mama.ts';
import { rmaPositional } from '../batch/rma.ts';
import { smaPositional } from '../batch/sma.ts';
import { ssfPositional } from '../batch/ssf.ts';
import { t3Positional } from '../batch/t3.ts';
import { temaPositional } from '../batch/tema.ts';
import { trimaPositional } from '../batch/trima.ts';
import { usfPositional } from '../batch/usf.ts';
import { vidyaPositional } from '../batch/vidya.ts';
import { wmaPositional } from '../batch/wma.ts';
import { zlemaPositional } from '../batch/zlema.ts';
import { PARAM_RANGES, maLookbackPositional, maOptionsOf } from '../shared/ma.ts';
import type { MaOptions, MaResult, maLookback } from '../shared/ma.ts';

let ma_famaScratch_slot: Float64Array | null = null;

/** @internal */
export function maImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let famaScratch!: Float64Array;
  let retCode: RetCode = RetCode.SUCCESS;
  let nbElement = 0;
  let outIdx = 0;
  let todayIdx = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  /* Nothing to produce: the range ends before the lookback. Answer here
   * rather than forwarding.
   *
   * The VALUE is the same either way: ma_lookback returns exactly the lookback
   * the arm's callee computes for itself, from the same arguments the arm
   * passes it, and every callee clamps startIdx to that lookback and yields
   * 0,0 without reading. What changes is whose frame answers, and that is
   * visible to one caller only - the zero-length no-I/O probe. It hands the
   * body empty arrays on this range to check that nothing is read; forwarding
   * makes the callee's PUBLIC input bound (endIdx + 1 elements, no
   * sub-lookback escape) answer TA_BAD_PARAM before any array is reached, so
   * the probe cannot tell "read nothing" from "never ran". ma was the last
   * core withheld from that sweep for exactly this reason; apo, bbands, ppo,
   * pvo and stddev already carried this guard. No legitimate caller is
   * affected: ma's own public tier already requires endIdx + 1 input elements,
   * and on this range the callee's OUTPUT bound is 0, so a caller sizing by
   * the published formula was never rejected by it.
   *
   * It cannot mask a TA_BAD_PARAM. An optInMAType outside the enum is refused
   * by the generated entry point above this guard. An in-range member with no
   * arm here would reach ma_lookback's own default and get 0, and 0 > endIdx
   * is false for every endIdx the entry point admits, so control still reaches
   * the switch and still answers TA_BAD_PARAM. The identity path below is out
   * of the guard's reach for the same reason - its lookback is 0.
   */
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* No-smoothing identity: period 1 (every MA type) or the explicit
   * TA_MAType_DISABLED (any period, issue #93). One copy path, lookback 0.
   */
  if (optInTimePeriod === 1 || optInMAType === MAType.DISABLED) {
    nbElement = endIdx - startIdx + 1;
    outNBElement.value = nbElement;
    todayIdx = startIdx;
    outIdx = 0;
    if (outIdx < nbElement) {
      const _wn = nbElement - outIdx;
      const _w1_0 = outIdx;
      const _w0_0 = todayIdx;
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
      todayIdx += _wn;
    }
    outBegIdx.value = startIdx;
    return RetCode.SUCCESS;
  }
  /* Simply forward the job to the corresponding TA function. */
  switch (optInMAType) {
    case MAType.SMA: {
      const _xr0 = smaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr0.begIdx;
      outNBElement.value = _xr0.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.EMA: {
      const _xr1 = emaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr1.begIdx;
      outNBElement.value = _xr1.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.WMA: {
      const _xr2 = wmaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr2.begIdx;
      outNBElement.value = _xr2.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.DEMA: {
      const _xr3 = demaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr3.begIdx;
      outNBElement.value = _xr3.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.TEMA: {
      const _xr4 = temaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr4.begIdx;
      outNBElement.value = _xr4.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.TRIMA: {
      const _xr5 = trimaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr5.begIdx;
      outNBElement.value = _xr5.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.KAMA: {
      const _xr6 = kamaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr6.begIdx;
      outNBElement.value = _xr6.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.MAMA: {
      /* The optInTimePeriod is ignored. */
      famaScratch = scratchF64(ma_famaScratch_slot, endIdx - startIdx + 1);
      ma_famaScratch_slot = null;
      const _xr7 = mamaPositional(startIdx, endIdx, inReal, 0.5, 0.05, outReal, famaScratch, core);
      outBegIdx.value = _xr7.begIdx;
      outNBElement.value = _xr7.count;
      retCode = RetCode.SUCCESS;
      ma_famaScratch_slot = keepScratch(ma_famaScratch_slot, famaScratch);
      break;
    }
    case MAType.T3: {
      const _xr8 = t3Positional(startIdx, endIdx, inReal, optInTimePeriod, 0.7, outReal, core);
      outBegIdx.value = _xr8.begIdx;
      outNBElement.value = _xr8.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.HMA: {
      const _xr9 = hmaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr9.begIdx;
      outNBElement.value = _xr9.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.ZLEMA: {
      const _xr10 = zlemaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr10.begIdx;
      outNBElement.value = _xr10.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.RMA: {
      const _xr11 = rmaPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr11.begIdx;
      outNBElement.value = _xr11.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.VIDYA: {
      /* The one period is the EMA length; the CMO period is round(3n/4),
       * Chande's 12:9 ratio.
       */
      const _xr12 = vidyaPositional(startIdx, endIdx, inReal, optInTimePeriod, (((((3 * optInTimePeriod) | 0) + 2) / 4) | 0), outReal, core);
      outBegIdx.value = _xr12.begIdx;
      outNBElement.value = _xr12.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.ALMA: {
      const _xr13 = almaPositional(startIdx, endIdx, inReal, optInTimePeriod, 6.0, 0.85, outReal, core);
      outBegIdx.value = _xr13.begIdx;
      outNBElement.value = _xr13.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.SSF: {
      const _xr14 = ssfPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr14.begIdx;
      outNBElement.value = _xr14.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    case MAType.USF: {
      const _xr15 = usfPositional(startIdx, endIdx, inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = _xr15.begIdx;
      outNBElement.value = _xr15.count;
      retCode = RetCode.SUCCESS;
      break;
    }
    default: {
      retCode = RetCode.BAD_PARAM;
      break;
    }
  }
  return retCode;
}

/** @internal */
export function maPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('MA', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MA', startIdx, endIdx);
  }
  const guardLookback = maLookbackPositional(optInTimePeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MA', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Generic moving-average dispatcher that forwards the job to the MA implementation
 * selected by maType. Single uniform interface over all TA-Lib moving averages.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ma](https://ta-lib.org/functions/ma).
 *
 * **Notes**
 * - A period of 1 performs no smoothing for every MAType: the output is a copy of
 *   the input.
 * - `MAType.DISABLED` bypasses smoothing explicitly, for any period: the output is
 *   a copy of the input with a lookback of 0. Every function that takes an MAType
 *   parameter accepts it.
 * - `MAType.DEFAULT` selects the documented default of the parameter it is passed
 *   to — SMA here, EMA for APO, PPO and PVO. Every function that takes an MAType
 *   parameter accepts it.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link maLookback} is a success with empty outputs.
 *
 * @param real - Series to average.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MaOptions}.
 * @returns `begIdx` and the values; see {@link MaResult}. Each output is a view of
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
 * import { MAType, ma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ma(series, { timePeriod: 30, maType: MAType.SMA });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`dema`](https://ta-lib.org/functions/dema)
 * @see [`tema`](https://ta-lib.org/functions/tema)
 * @see [`trima`](https://ta-lib.org/functions/trima)
 * @see [`kama`](https://ta-lib.org/functions/kama)
 * @see [`mama`](https://ta-lib.org/functions/mama)
 * @see [`t3`](https://ta-lib.org/functions/t3)
 * @see [`hma`](https://ta-lib.org/functions/hma)
 * @see [`zlema`](https://ta-lib.org/functions/zlema)
 * @see [`rma`](https://ta-lib.org/functions/rma)
 * @see [`vidya`](https://ta-lib.org/functions/vidya)
 * @see [`alma`](https://ta-lib.org/functions/alma)
 * @see [`ssf`](https://ta-lib.org/functions/ssf)
 * @see [`usf`](https://ta-lib.org/functions/usf)
 */
export function ma(real: ArrayLike<number>, options?: MaOptions): MaResult {
  const o = maOptionsOf('MA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('MA', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MA', startIdx, endIdx);
  }
  const guardLookback = maLookbackPositional(optInTimePeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MA', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('MA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
