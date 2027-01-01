// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JK       John Kingola
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120526 JK     Initial Version (#666).
 *  120626 MF,CC  Speed optimization: batch in amortized constant time
 *                per bar, one division per peak run (#666).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, maxddLookbackPositional, maxddOptionsOf } from '../shared/maxdd.ts';
import type { MaxddOptions, MaxddResult, maxddLookback } from '../shared/maxdd.ts';

/* Using maxdd_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

let maxdd_win_slot: Float64Array | null = null;
let maxdd_sufDrawdown_slot: Float64Array | null = null;
let maxdd_sufPeak_slot: Float64Array | null = null;
let maxdd_recPeak_slot: Float64Array | null = null;
let maxdd_recLow_slot: Float64Array | null = null;
let maxdd_recDrawdown_slot: Float64Array | null = null;

/** @internal */
export function maxddImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let win!: Float64Array;
  let sufDrawdown!: Float64Array;
  let sufPeak!: Float64Array;
  let recPeak!: Float64Array;
  let recLow!: Float64Array;
  let recDrawdown!: Float64Array;
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
  let i = 0;
  let k = 0;
  let blockStart = 0;
  let haveFront = 0;
  let frontLeft = 0;
  let nRec = 0;
  let nLow = 0;
  let sp = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* Below this period the rescan of the base is faster. */
  if (optInTimePeriod < 10) {
    while (today <= endIdx) {
      let peak = 0;
      let value = 0;
      let drawdown = 0;
      let maxDrawdown = 0;
      peak = 0.0;
      maxDrawdown = 0.0;
      for (i = optInTimePeriod; i-- !== 0; ) {
        value = inReal[today - i];
        if (i === optInTimePeriod - 1 || value > peak) {
          peak = value;
        } else if (peak !== 0.0) {
          drawdown = (peak - value) / peak;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
      }
      outReal[outIdx++] = 100.0 * maxDrawdown;
      today += 1;
    }
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  /* A window is a suffix of the previous block of optInTimePeriod bars and
   * a prefix of the current one. Every term combined below is a drawdown
   * the rescan computes from the same two doubles, so the bits match. Every
   * input read precedes the writes that could reach it and the previous
   * block is read from a copy, so outReal may alias inReal.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    win = maxdd_win_slot ?? new Float64Array(256);
    maxdd_win_slot = null;
  } else {
    win = new Float64Array(optInTimePeriod);
  }
  if (win.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sufDrawdown = maxdd_sufDrawdown_slot ?? new Float64Array(256);
    maxdd_sufDrawdown_slot = null;
  } else {
    sufDrawdown = new Float64Array(optInTimePeriod);
  }
  if (sufDrawdown.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sufPeak = maxdd_sufPeak_slot ?? new Float64Array(256);
    maxdd_sufPeak_slot = null;
  } else {
    sufPeak = new Float64Array(optInTimePeriod);
  }
  if (sufPeak.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    recPeak = maxdd_recPeak_slot ?? new Float64Array(256);
    maxdd_recPeak_slot = null;
  } else {
    recPeak = new Float64Array(optInTimePeriod);
  }
  if (recPeak.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    recLow = maxdd_recLow_slot ?? new Float64Array(256);
    maxdd_recLow_slot = null;
  } else {
    recLow = new Float64Array(optInTimePeriod);
  }
  if (recLow.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    recDrawdown = maxdd_recDrawdown_slot ?? new Float64Array(256);
    maxdd_recDrawdown_slot = null;
  } else {
    recDrawdown = new Float64Array(optInTimePeriod);
  }
  if (recDrawdown.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  blockStart = startIdx - lookback;
  haveFront = 0;
  while (blockStart <= endIdx) {
    let peak = 0;
    let trough = 0;
    let value = 0;
    let drawdown = 0;
    let maxDrawdown = 0;
    let frontPeak = 0;
    let lowBefore = 0;
    let backLow = 0;
    let allDrawdown = 0;
    let newDrawdown = 0;
    frontPeak = 0.0;
    if (haveFront !== 0) {
      /* The peaks seen from bar i on, each with its run's lowest value
       * and the largest drawdown of it and every later peak.
       */
      sp = 0;
      peak = win[lookback];
      for (i = lookback; i >= 0; i -= 1) {
        value = win[i];
        trough = value;
        while (sp > 0 && recPeak[sp - 1] <= value) {
          if (recLow[sp - 1] < trough) {
            trough = recLow[sp - 1];
          }
          sp -= 1;
        }
        drawdown = 0.0;
        if (value > 0.0) {
          drawdown = (value - trough) / value;
        }
        if (sp > 0 && recDrawdown[sp - 1] > drawdown) {
          drawdown = recDrawdown[sp - 1];
        }
        recPeak[sp] = value;
        recLow[sp] = trough;
        recDrawdown[sp] = drawdown;
        sp += 1;
        sufDrawdown[i] = drawdown;
        if (value > peak) {
          peak = value;
        }
        sufPeak[i] = peak;
      }
    }
    /* frontPeak only falls as the window moves and the back's peaks only
     * rise, so nLow, the count of back peaks <= frontPeak, moves one way.
     */
    nRec = 0;
    nLow = 0;
    trough = 0.0;
    backLow = 0.0;
    allDrawdown = 0.0;
    newDrawdown = 0.0;
    k = 0;
    while (k < optInTimePeriod && blockStart + k <= endIdx) {
      value = inReal[blockStart + k];
      win[k] = value;
      frontLeft = 0;
      if (haveFront !== 0 && k !== lookback) {
        frontLeft = 1;
        frontPeak = sufPeak[k + 1];
        while (nLow > 0 && recPeak[nLow - 1] > frontPeak) {
          nLow -= 1;
          if (nLow < nRec - 1 && recDrawdown[nLow] > newDrawdown) {
            newDrawdown = recDrawdown[nLow];
          }
        }
      }
      if (nRec === 0 || value > recPeak[nRec - 1]) {
        if (nRec > 0) {
          peak = recPeak[nRec - 1];
          drawdown = 0.0;
          if (peak > 0.0) {
            drawdown = (peak - trough) / peak;
          }
          recDrawdown[nRec - 1] = drawdown;
          if (drawdown > allDrawdown) {
            allDrawdown = drawdown;
          }
          if (nRec - 1 >= nLow && drawdown > newDrawdown) {
            newDrawdown = drawdown;
          }
        }
        recPeak[nRec] = value;
        recLow[nRec] = backLow;
        nRec += 1;
        trough = value;
        nLow += +(frontLeft !== 0 && value <= frontPeak);
      } else if (value < trough) {
        trough = value;
      }
      if (k === 0 || value < backLow) {
        backLow = value;
      }
      if (blockStart + k >= startIdx) {
        peak = recPeak[nRec - 1];
        drawdown = 0.0;
        if (peak > 0.0) {
          drawdown = (peak - trough) / peak;
        }
        if (frontLeft === 0) {
          maxDrawdown = allDrawdown;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        } else {
          maxDrawdown = sufDrawdown[k + 1];
          if (nLow > 0 && frontPeak > 0.0) {
            lowBefore = backLow;
            if (nLow < nRec) {
              lowBefore = recLow[nLow];
            }
            value = (frontPeak - lowBefore) / frontPeak;
            if (value > maxDrawdown) {
              maxDrawdown = value;
            }
          }
          if (newDrawdown > maxDrawdown) {
            maxDrawdown = newDrawdown;
          }
          if (nLow < nRec && drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
        outReal[outIdx++] = 100.0 * maxDrawdown;
      }
      k += 1;
    }
    haveFront = 1;
    blockStart = blockStart + optInTimePeriod;
  }
  if (win.length === 256) {
    maxdd_win_slot = win;
  }
  if (sufDrawdown.length === 256) {
    maxdd_sufDrawdown_slot = sufDrawdown;
  }
  if (sufPeak.length === 256) {
    maxdd_sufPeak_slot = sufPeak;
  }
  if (recPeak.length === 256) {
    maxdd_recPeak_slot = recPeak;
  }
  if (recLow.length === 256) {
    maxdd_recLow_slot = recLow;
  }
  if (recDrawdown.length === 256) {
    maxdd_recDrawdown_slot = recDrawdown;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function maxddPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MAXDD', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MAXDD', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MAXDD', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MAXDD', startIdx, endIdx);
  }
  const guardLookback = maxddLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXDD', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MAXDD', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MAXDD', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MAXDD', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maxddImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAXDD', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The largest percent decline from a running peak to a later value within each
 * N-bar window. It reads the worst loss an investor holding through the window
 * would have sat on: 0 while every bar is a new high, and larger as the deepest
 * fall grows; recoveries after the trough do not reduce it. A standard risk
 * statistic of fund and strategy reporting, and the denominator of the Calmar
 * ratio.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maxdd](https://ta-lib.org/functions/maxdd).
 *
 * **Notes**
 * - **The input is assumed positive.** The highest earlier value in the window is
 *   the divisor. Where it is exactly 0 the bar counts as no drawdown. A series
 *   that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here: a peak near zero is a small divisor and the output can
 *   be very large; no error is returned.
 * - The peak starts over at the first bar of each window, so the first value needs
 *   N bars and a fall from a high before the window does not count.
 * - A period equal to the series length gives, at the last bar, the whole-sample
 *   maximum drawdown other libraries report.
 * - The result is a percent, from 0 to 100 on positive input: 25 is a fall of a
 *   quarter from the peak.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link maxddLookback} is a success with empty outputs.
 *
 * @param real - Input price or equity series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MaxddOptions}.
 * @returns `begIdx` and the values; see {@link MaxddResult}. Each output is a view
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
 * import { maxdd } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = maxdd(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ulcer`](https://ta-lib.org/functions/ulcer)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 */
export function maxdd(real: ArrayLike<number>, options?: MaxddOptions): MaxddResult {
  const o = maxddOptionsOf('MAXDD', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MAXDD', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXDD', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MAXDD', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MAXDD', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MAXDD', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MAXDD', startIdx, endIdx);
  }
  const guardLookback = maxddLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXDD', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MAXDD', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MAXDD', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('MAXDD', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maxddImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAXDD', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
