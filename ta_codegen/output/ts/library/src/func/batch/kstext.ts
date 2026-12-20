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
 *  100126 MF,CC  First version (#491).
 *  101126 MF,CC  Each lookback is asked once per call (#522).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

import { EMAVariation, MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { rocPositional } from '../batch/roc.ts';
import { PARAM_RANGES, kstextLookbackPositional, kstextOptionsOf } from '../shared/kstext.ts';
import type { KstextOptions, KstextResult, kstextLookback } from '../shared/kstext.ts';

let kstext_kstBuffer_slot: Float64Array | null = null;
let kstext_tempBuffer_slot: Float64Array | null = null;

/** @internal */
export function kstextImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: number,
  optInSignalMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
): RetCode {
  let kstBuffer!: Float64Array;
  let tempBuffer!: Float64Array;
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let lookbackMA = 0;
  let sigStart = 0;
  let rocStart1 = 0;
  let rocStart2 = 0;
  let rocStart3 = 0;
  let rocStart4 = 0;
  let lookbackMA1 = 0;
  let lookbackMA2 = 0;
  let lookbackMA3 = 0;
  let lookbackMA4 = 0;
  let tempInteger = 0;
  const tempBegIdx = new MInteger();
  const rocNb = new MInteger();
  const kstNb = new MInteger();
  const legNb = new MInteger();
  const sigNb = new MInteger();
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 10;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 15;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC3Period === Core.INTEGER_DEFAULT) {
    optInROC3Period = 20;
  } else if (optInROC3Period < 1 || optInROC3Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC4Period === Core.INTEGER_DEFAULT) {
    optInROC4Period = 30;
  } else if (optInROC4Period < 1 || optInROC4Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA1Period === Core.INTEGER_DEFAULT) {
    optInMA1Period = 10;
  } else if (optInMA1Period < 1 || optInMA1Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA2Period === Core.INTEGER_DEFAULT) {
    optInMA2Period = 10;
  } else if (optInMA2Period < 1 || optInMA2Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA3Period === Core.INTEGER_DEFAULT) {
    optInMA3Period = 10;
  } else if (optInMA3Period < 1 || optInMA3Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMA4Period === Core.INTEGER_DEFAULT) {
    optInMA4Period = 15;
  } else if (optInMA4Period < 1 || optInMA4Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROCMAType === Core.INTEGER_DEFAULT || optInROCMAType === MAType.DEFAULT) {
    optInROCMAType = MAType.SMA;
  } else if (optInROCMAType < MATypes.Min || optInROCMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalMAType === Core.INTEGER_DEFAULT || optInSignalMAType === MAType.DEFAULT) {
    optInSignalMAType = MAType.SMA;
  } else if (optInSignalMAType < MATypes.Min || optInSignalMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outKST === outKSTSignal)) {
    return RetCode.BAD_PARAM;
  }
  /* With every type SMA this is bit-exact with kst(): each leg's average
   * starts on the first bar the signal consumes, and the line accumulates
   * its legs left to right. Changing either breaks the equality.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* lookbackTotal must stay kstext_lookback() of the same parameters. */
  lookbackSignal = maLookbackPositional(optInSignalPeriod, (optInSignalMAType as MAType), core);
  lookbackMA1 = maLookbackPositional(optInMA1Period, (optInROCMAType as MAType), core);
  lookbackMA2 = maLookbackPositional(optInMA2Period, (optInROCMAType as MAType), core);
  lookbackMA3 = maLookbackPositional(optInMA3Period, (optInROCMAType as MAType), core);
  lookbackMA4 = maLookbackPositional(optInMA4Period, (optInROCMAType as MAType), core);
  lookbackTotal = optInROC1Period + lookbackMA1;
  tempInteger = optInROC2Period + lookbackMA2;
  if (tempInteger > lookbackTotal) {
    lookbackTotal = tempInteger;
  }
  tempInteger = optInROC3Period + lookbackMA3;
  if (tempInteger > lookbackTotal) {
    lookbackTotal = tempInteger;
  }
  tempInteger = optInROC4Period + lookbackMA4;
  if (tempInteger > lookbackTotal) {
    lookbackTotal = tempInteger;
  }
  lookbackTotal += lookbackSignal;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  sigStart = startIdx - lookbackSignal;
  /* Both buffers are sized by the longest leg average: a rate of change
   * starts its average's lookback before sigStart.
   */
  lookbackMA = lookbackMA1;
  if (lookbackMA2 > lookbackMA) {
    lookbackMA = lookbackMA2;
  }
  if (lookbackMA3 > lookbackMA) {
    lookbackMA = lookbackMA3;
  }
  if (lookbackMA4 > lookbackMA) {
    lookbackMA = lookbackMA4;
  }
  /* The first-bar seed: each rate of change starts on its first bar, so
   * each leg average seeds there and is entered at sigStart.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    rocStart1 = optInROC1Period;
    rocStart2 = optInROC2Period;
    rocStart3 = optInROC3Period;
    rocStart4 = optInROC4Period;
    tempInteger = endIdx + 1;
  } else {
    rocStart1 = sigStart - lookbackMA1;
    rocStart2 = sigStart - lookbackMA2;
    rocStart3 = sigStart - lookbackMA3;
    rocStart4 = sigStart - lookbackMA4;
    tempInteger = endIdx - sigStart + 1 + lookbackMA;
  }
  kstBuffer = scratchF64(kstext_kstBuffer_slot, tempInteger);
  kstext_kstBuffer_slot = null;
  tempBuffer = scratchF64(kstext_tempBuffer_slot, tempInteger);
  kstext_tempBuffer_slot = null;
  const _xr0 = rocPositional(rocStart1, endIdx, inReal, optInROC1Period, kstBuffer, core);
  tempBegIdx.value = _xr0.begIdx;
  rocNb.value = _xr0.count;
  const _xr1 = maPositional(sigStart - rocStart1, rocNb.value - 1, kstBuffer, optInMA1Period, (optInROCMAType as MAType), kstBuffer, core);
  tempBegIdx.value = _xr1.begIdx;
  kstNb.value = _xr1.count;
  const _xr2 = rocPositional(rocStart2, endIdx, inReal, optInROC2Period, tempBuffer, core);
  tempBegIdx.value = _xr2.begIdx;
  rocNb.value = _xr2.count;
  const _xr3 = maPositional(sigStart - rocStart2, rocNb.value - 1, tempBuffer, optInMA2Period, (optInROCMAType as MAType), tempBuffer, core);
  tempBegIdx.value = _xr3.begIdx;
  legNb.value = _xr3.count;
  for (i = 0; i < kstNb.value; i += 1) {
    kstBuffer[i] = kstBuffer[i] + 2.0 * tempBuffer[i];
  }
  const _xr4 = rocPositional(rocStart3, endIdx, inReal, optInROC3Period, tempBuffer, core);
  tempBegIdx.value = _xr4.begIdx;
  rocNb.value = _xr4.count;
  const _xr5 = maPositional(sigStart - rocStart3, rocNb.value - 1, tempBuffer, optInMA3Period, (optInROCMAType as MAType), tempBuffer, core);
  tempBegIdx.value = _xr5.begIdx;
  legNb.value = _xr5.count;
  for (i = 0; i < kstNb.value; i += 1) {
    {
      const _a: number = 3.0, _b: number = tempBuffer[i], _c: number = kstBuffer[i];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      kstBuffer[i] = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  const _xr7 = rocPositional(rocStart4, endIdx, inReal, optInROC4Period, tempBuffer, core);
  tempBegIdx.value = _xr7.begIdx;
  rocNb.value = _xr7.count;
  const _xr8 = maPositional(sigStart - rocStart4, rocNb.value - 1, tempBuffer, optInMA4Period, (optInROCMAType as MAType), tempBuffer, core);
  tempBegIdx.value = _xr8.begIdx;
  legNb.value = _xr8.count;
  for (i = 0; i < kstNb.value; i += 1) {
    kstBuffer[i] = kstBuffer[i] + 4.0 * tempBuffer[i];
  }
  /* Every read of inReal is done: an output may alias it. */
  outKST.set(kstBuffer.subarray(lookbackSignal, lookbackSignal + (endIdx - startIdx + 1)), 0);
  const _xr9 = maPositional(0, kstNb.value - 1, kstBuffer, optInSignalPeriod, (optInSignalMAType as MAType), outKSTSignal, core);
  tempBegIdx.value = _xr9.begIdx;
  sigNb.value = _xr9.count;
  kstext_kstBuffer_slot = keepScratch(kstext_kstBuffer_slot, kstBuffer);
  kstext_tempBuffer_slot = keepScratch(kstext_tempBuffer_slot, tempBuffer);
  outBegIdx.value = startIdx;
  outNBElement.value = sigNb.value;
  return RetCode.SUCCESS;
}

/** @internal */
export function kstextPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInMA1Period: number,
  optInMA2Period: number,
  optInMA3Period: number,
  optInMA4Period: number,
  optInSignalPeriod: number,
  optInROCMAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KSTEXT', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KSTEXT', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInROC1Period !== 'number' || (optInROC1Period | 0) !== optInROC1Period) {
    optInROC1Period = requireInt32('KSTEXT', 'roc1Period', optInROC1Period);
  }
  if (optInROC1Period === 0) {
    optInROC1Period = 0;
  }
  if (typeof optInROC2Period !== 'number' || (optInROC2Period | 0) !== optInROC2Period) {
    optInROC2Period = requireInt32('KSTEXT', 'roc2Period', optInROC2Period);
  }
  if (optInROC2Period === 0) {
    optInROC2Period = 0;
  }
  if (typeof optInROC3Period !== 'number' || (optInROC3Period | 0) !== optInROC3Period) {
    optInROC3Period = requireInt32('KSTEXT', 'roc3Period', optInROC3Period);
  }
  if (optInROC3Period === 0) {
    optInROC3Period = 0;
  }
  if (typeof optInROC4Period !== 'number' || (optInROC4Period | 0) !== optInROC4Period) {
    optInROC4Period = requireInt32('KSTEXT', 'roc4Period', optInROC4Period);
  }
  if (optInROC4Period === 0) {
    optInROC4Period = 0;
  }
  if (typeof optInMA1Period !== 'number' || (optInMA1Period | 0) !== optInMA1Period) {
    optInMA1Period = requireInt32('KSTEXT', 'ma1Period', optInMA1Period);
  }
  if (optInMA1Period === 0) {
    optInMA1Period = 0;
  }
  if (typeof optInMA2Period !== 'number' || (optInMA2Period | 0) !== optInMA2Period) {
    optInMA2Period = requireInt32('KSTEXT', 'ma2Period', optInMA2Period);
  }
  if (optInMA2Period === 0) {
    optInMA2Period = 0;
  }
  if (typeof optInMA3Period !== 'number' || (optInMA3Period | 0) !== optInMA3Period) {
    optInMA3Period = requireInt32('KSTEXT', 'ma3Period', optInMA3Period);
  }
  if (optInMA3Period === 0) {
    optInMA3Period = 0;
  }
  if (typeof optInMA4Period !== 'number' || (optInMA4Period | 0) !== optInMA4Period) {
    optInMA4Period = requireInt32('KSTEXT', 'ma4Period', optInMA4Period);
  }
  if (optInMA4Period === 0) {
    optInMA4Period = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('KSTEXT', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (typeof optInROCMAType !== 'number' || (optInROCMAType | 0) !== optInROCMAType) {
    optInROCMAType = requireInt32('KSTEXT', 'rocMaType', optInROCMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInROCMAType === 0) {
    optInROCMAType = 0;
  }
  if (typeof optInSignalMAType !== 'number' || (optInSignalMAType | 0) !== optInSignalMAType) {
    optInSignalMAType = requireInt32('KSTEXT', 'signalMaType', optInSignalMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSignalMAType === 0) {
    optInSignalMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KSTEXT', startIdx, endIdx);
  }
  const guardLookback = kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('KSTEXT', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('KSTEXT', 'real', inReal, guardInLen);
  }
  if (!(outKST instanceof Float64Array && outKST.length >= guardOutLen && outKST.length > 0 && Number.isInteger(outKST.length))) {
    requireOutput('KSTEXT', 'outKst', outKST, guardOutLen, Float64Array);
  }
  if (!(outKSTSignal instanceof Float64Array && outKSTSignal.length >= guardOutLen && outKSTSignal.length > 0 && Number.isInteger(outKSTSignal.length))) {
    requireOutput('KSTEXT', 'outKstSignal', outKSTSignal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outKST !== inRealF64 && overlaps(outKST, inRealF64)) {
    if (overlapsPartly(outKST, inRealF64)) {
      throw sharedMemory('KSTEXT', 'outKst', 'real');
    }
    inRealBody = outKST;
  }
  if (outKSTSignal !== inRealF64 && overlaps(outKSTSignal, inRealF64)) {
    if (overlapsPartly(outKSTSignal, inRealF64)) {
      throw sharedMemory('KSTEXT', 'outKstSignal', 'real');
    }
    inRealBody = outKSTSignal;
  }
  if (overlaps(outKST, outKSTSignal)) {
    throw sharedMemory('KSTEXT', 'outKst', 'outKstSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kstextImpl(core, startIdx, endIdx, inRealBody, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, outBegIdx, outNBElement, outKST, outKSTSignal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KSTEXT', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Know Sure Thing with selectable moving averages: Pring's weighted sum of four
 * smoothed rates of change, with a signal line. One MA type smooths the four legs
 * and another the signal line. `KST` is Pring's definition, with simple averages
 * throughout. Formulas published since then smooth the legs exponentially, and
 * Pring allows a simple or an exponential signal line. The reading is the same as
 * `KST`'s: above zero the combined momentum is positive, and the usual signals are
 * the line crossing its signal line and the line changing direction.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kstext](https://ta-lib.org/functions/kstext).
 *
 * **Notes**
 * - **The input is assumed positive.** The price each rate of change looks back to
 *   is its divisor. Near zero the divisor is small and the output very large; no
 *   error is returned. A series that reaches or crosses zero, such as an
 *   oscillator or a spread, has no meaningful result here.
 * - With both MA types set to `MAType.SMA` the outputs are those of `KST`.
 * - Both outputs start at the first bar where the signal line exists. A signal
 *   period of 1 disables signal-line smoothing for every signal MAType: the signal
 *   is then a copy of the line.
 * - The unstable period of a selected MA type lengthens the lookback, for the legs
 *   and for the signal line separately.
 * - `MAType.MAMA` ignores its period argument, so where it is selected every
 *   period above 1 gives the same average.
 * - Each rate of change follows `ROC`: a zero price in the denominator makes that
 *   term 0.
 * - The weights go with leg position, not with the length of the rate of change.
 *
 * `outKst[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link kstextLookback} is a success with empty outputs.
 *
 * @param real - Source price series (canonically the close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link KstextOptions}.
 * @returns `begIdx` and the values; see {@link KstextResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type, two buffers sharing memory
 *   or a buffer sharing memory with a `Float64Array` input it is not. Checked before
 *   anything is written.
 *
 * @example
 * ```ts
 * import { MAType, kstext } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outKst, outKstSignal } = kstext(series, {
 *   roc1Period: 10,
 *   roc2Period: 15,
 *   roc3Period: 20,
 *   roc4Period: 30,
 *   ma1Period: 10,
 *   ma2Period: 10,
 *   ma3Period: 10,
 *   ma4Period: 15,
 *   signalPeriod: 9,
 *   rocMaType: MAType.SMA,
 *   signalMaType: MAType.SMA,
 * });
 * console.log(outKst.length + ' values from bar ' + begIdx + ':');
 * console.log('outKst = [' + outKst[0]?.toFixed(4) + ', ..., ' + outKst[outKst.length - 1]?.toFixed(4) + ']');
 * console.log('outKstSignal = [' + outKstSignal[0]?.toFixed(4) + ', ..., ' + outKstSignal[outKstSignal.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`kst`](https://ta-lib.org/functions/kst)
 * @see [`roc`](https://ta-lib.org/functions/roc)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`macdext`](https://ta-lib.org/functions/macdext)
 * @see [`coppock`](https://ta-lib.org/functions/coppock)
 */
export function kstext(real: ArrayLike<number>, options?: KstextOptions): KstextResult {
  const o = kstextOptionsOf('KSTEXT', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('KSTEXT', 'real', real);
    }
  }
  let optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  let optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  let optInROC3Period = orDefault(o.roc3Period, Core.INTEGER_DEFAULT);
  let optInROC4Period = orDefault(o.roc4Period, Core.INTEGER_DEFAULT);
  let optInMA1Period = orDefault(o.ma1Period, Core.INTEGER_DEFAULT);
  let optInMA2Period = orDefault(o.ma2Period, Core.INTEGER_DEFAULT);
  let optInMA3Period = orDefault(o.ma3Period, Core.INTEGER_DEFAULT);
  let optInMA4Period = orDefault(o.ma4Period, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  let optInROCMAType = orDefault(o.rocMaType, Core.INTEGER_DEFAULT);
  let optInSignalMAType = orDefault(o.signalMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('KSTEXT', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outKSTArg = o.outKst;
  const outKSTSignalArg = o.outKstSignal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KSTEXT', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KSTEXT', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInROC1Period !== 'number' || (optInROC1Period | 0) !== optInROC1Period) {
    optInROC1Period = requireInt32('KSTEXT', 'roc1Period', optInROC1Period);
  }
  if (optInROC1Period === 0) {
    optInROC1Period = 0;
  }
  if (typeof optInROC2Period !== 'number' || (optInROC2Period | 0) !== optInROC2Period) {
    optInROC2Period = requireInt32('KSTEXT', 'roc2Period', optInROC2Period);
  }
  if (optInROC2Period === 0) {
    optInROC2Period = 0;
  }
  if (typeof optInROC3Period !== 'number' || (optInROC3Period | 0) !== optInROC3Period) {
    optInROC3Period = requireInt32('KSTEXT', 'roc3Period', optInROC3Period);
  }
  if (optInROC3Period === 0) {
    optInROC3Period = 0;
  }
  if (typeof optInROC4Period !== 'number' || (optInROC4Period | 0) !== optInROC4Period) {
    optInROC4Period = requireInt32('KSTEXT', 'roc4Period', optInROC4Period);
  }
  if (optInROC4Period === 0) {
    optInROC4Period = 0;
  }
  if (typeof optInMA1Period !== 'number' || (optInMA1Period | 0) !== optInMA1Period) {
    optInMA1Period = requireInt32('KSTEXT', 'ma1Period', optInMA1Period);
  }
  if (optInMA1Period === 0) {
    optInMA1Period = 0;
  }
  if (typeof optInMA2Period !== 'number' || (optInMA2Period | 0) !== optInMA2Period) {
    optInMA2Period = requireInt32('KSTEXT', 'ma2Period', optInMA2Period);
  }
  if (optInMA2Period === 0) {
    optInMA2Period = 0;
  }
  if (typeof optInMA3Period !== 'number' || (optInMA3Period | 0) !== optInMA3Period) {
    optInMA3Period = requireInt32('KSTEXT', 'ma3Period', optInMA3Period);
  }
  if (optInMA3Period === 0) {
    optInMA3Period = 0;
  }
  if (typeof optInMA4Period !== 'number' || (optInMA4Period | 0) !== optInMA4Period) {
    optInMA4Period = requireInt32('KSTEXT', 'ma4Period', optInMA4Period);
  }
  if (optInMA4Period === 0) {
    optInMA4Period = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('KSTEXT', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (typeof optInROCMAType !== 'number' || (optInROCMAType | 0) !== optInROCMAType) {
    optInROCMAType = requireInt32('KSTEXT', 'rocMaType', optInROCMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInROCMAType === 0) {
    optInROCMAType = 0;
  }
  if (typeof optInSignalMAType !== 'number' || (optInSignalMAType | 0) !== optInSignalMAType) {
    optInSignalMAType = requireInt32('KSTEXT', 'signalMaType', optInSignalMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSignalMAType === 0) {
    optInSignalMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KSTEXT', startIdx, endIdx);
  }
  const guardLookback = kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('KSTEXT', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('KSTEXT', 'real', inReal, guardInLen);
  }
  if (outKSTArg !== undefined && !(outKSTArg instanceof Float64Array && outKSTArg.length >= guardOutLen && outKSTArg.length > 0 && Number.isInteger(outKSTArg.length))) {
    requireOutput('KSTEXT', 'outKst', outKSTArg, guardOutLen, Float64Array);
  }
  if (outKSTSignalArg !== undefined && !(outKSTSignalArg instanceof Float64Array && outKSTSignalArg.length >= guardOutLen && outKSTSignalArg.length > 0 && Number.isInteger(outKSTSignalArg.length))) {
    requireOutput('KSTEXT', 'outKstSignal', outKSTSignalArg, guardOutLen, Float64Array);
  }
  const outKST = outKSTArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKSTArg;
  const outKSTSignal = outKSTSignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKSTSignalArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outKSTArg !== undefined && inRealF64 === inReal && outKST !== inRealF64 && overlaps(outKST, inRealF64)) {
    if (overlapsPartly(outKST, inRealF64)) {
      throw sharedMemory('KSTEXT', 'outKst', 'real');
    }
    inRealBody = outKST;
  }
  if (outKSTSignalArg !== undefined && inRealF64 === inReal && outKSTSignal !== inRealF64 && overlaps(outKSTSignal, inRealF64)) {
    if (overlapsPartly(outKSTSignal, inRealF64)) {
      throw sharedMemory('KSTEXT', 'outKstSignal', 'real');
    }
    inRealBody = outKSTSignal;
  }
  if (outKSTArg !== undefined && outKSTSignalArg !== undefined && overlaps(outKST, outKSTSignal)) {
    throw sharedMemory('KSTEXT', 'outKst', 'outKstSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kstextImpl(core, startIdx, endIdx, inRealBody, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, outBegIdx, outNBElement, outKST, outKSTSignal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KSTEXT', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outKst: count === outKST.length ? outKST : outKST.subarray(0, count), outKstSignal: count === outKSTSignal.length ? outKSTSignal : outKSTSignal.subarray(0, count) };
}
