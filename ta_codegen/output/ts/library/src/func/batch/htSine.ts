// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120802 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  122326 MF,CC  Reuse the sines and cosines of a cycle period.
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { htSineLookbackPositional, htSineOptionsOf } from '../shared/htSine.ts';
import type { HtSineOptions, HtSineResult, htSineLookback } from '../shared/htSine.ts';

/* Using ht_sine_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

let htSine_sinCos_slot: Float64Array | null = null;

/** @internal */
export function htSineImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outSine: Float64Array,
  outLeadSine: Float64Array,
): RetCode {
  let outIdx = 0;
  let i = 0;
  let lookbackTotal = 0;
  let today = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let adjustedPrevPeriod = 0;
  let period = 0;
  let trailingWMAIdx = 0;
  let periodWMASum = 0;
  let periodWMASub = 0;
  let trailingWMAValue = 0;
  let smoothedValue = 0;
  let a = 0;
  let b = 0;
  let hilbertTempReal = 0;
  let hilbertIdx = 0;
  const detrender_Odd = new Float64Array(3);
  const detrender_Even = new Float64Array(3);
  let detrender = 0;
  let prev_detrender_Odd = 0;
  let prev_detrender_Even = 0;
  let prev_detrender_input_Odd = 0;
  let prev_detrender_input_Even = 0;
  const Q1_Odd = new Float64Array(3);
  const Q1_Even = new Float64Array(3);
  let Q1 = 0;
  let prev_Q1_Odd = 0;
  let prev_Q1_Even = 0;
  let prev_Q1_input_Odd = 0;
  let prev_Q1_input_Even = 0;
  const jI_Odd = new Float64Array(3);
  const jI_Even = new Float64Array(3);
  let jI = 0;
  let prev_jI_Odd = 0;
  let prev_jI_Even = 0;
  let prev_jI_input_Odd = 0;
  let prev_jI_input_Even = 0;
  const jQ_Odd = new Float64Array(3);
  const jQ_Even = new Float64Array(3);
  let jQ = 0;
  let prev_jQ_Odd = 0;
  let prev_jQ_Even = 0;
  let prev_jQ_input_Odd = 0;
  let prev_jQ_input_Even = 0;
  let Q2 = 0;
  let I2 = 0;
  let prevQ2 = 0;
  let prevI2 = 0;
  let Re = 0;
  let Im = 0;
  let I1ForOddPrev2 = 0;
  let I1ForOddPrev3 = 0;
  let I1ForEvenPrev2 = 0;
  let I1ForEvenPrev3 = 0;
  let rad2Deg = 0;
  let deg2Rad = 0;
  let constDeg2RadBy360 = 0;
  let todayValue = 0;
  let smoothPeriod = 0;
  let smoothPrice!: Float64Array;
  let smoothPrice_Idx = 0;
  let maxIdx_smoothPrice = (50) - 1;
  let idx = 0;
  let DCPeriodInt = 0;
  let DCPhase = 0;
  let DCPeriod = 0;
  let imagPart = 0;
  let realPart = 0;
  let sinCos!: Float64Array;
  const rowPeriod = new Int32Array(51);
  let row = 0;
  let lastRow = 0;
  let rowStart = 0;
  let k = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if ((outSine === outLeadSine)) {
    return RetCode.BAD_PARAM;
  }
  a = 0.0962;
  b = 0.5769;
  /* Variable used for the price smoother (a weighted moving average). */
  /* Variables used for the Hilbert Transormation */
  /* Varaible used to keep track of the previous
   * smooth price. In the case of this algorithm,
   * we will never need more than 50 values.
   */
  smoothPrice = new Float64Array(maxIdx_smoothPrice + 1);
  /* Variable used to calculate the dominant cycle phase */
  /* The sine and cosine of the i-th of N angles, at sinCos[row*row - row + 2*i],
   * filled when a bar first needs them. A long call gives each N a row of its
   * own. A short one holds a single row: a buffer for all of them would cost it
   * more than it saves.
   */
  /* circular buffer already declared */
  /* The following could be replaced by constant eventually. */
  tempReal = Math.atan(1);
  rad2Deg = 45.0 / tempReal;
  deg2Rad = 1.0 / rad2Deg;
  constDeg2RadBy360 = tempReal * 8.0;
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = htSineLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (endIdx - startIdx < 20) {
    lastRow = 0;
    i = 100;
  } else {
    lastRow = 50;
    i = 2550;
  }
  if (i < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (i <= 2550) {
    sinCos = htSine_sinCos_slot ?? new Float64Array(2550);
    htSine_sinCos_slot = null;
  } else {
    sinCos = new Float64Array(i);
  }
  if (sinCos.length < i) {
    return RetCode.INTERNAL_ERROR;
  }
  outBegIdx.value = startIdx;
  /* Initialize the price smoother, which is simply a weighted
   * moving average of the price.
   * To understand this algorithm, I strongly suggest to understand
   * first how TA_WMA is done.
   */
  trailingWMAIdx = startIdx - lookbackTotal;
  today = trailingWMAIdx;
  /* Initialization is same as WMA, except loop is unrolled
   * for speed optimization.
   */
  tempReal = inReal[today++];
  periodWMASub = tempReal;
  periodWMASum = tempReal;
  tempReal = inReal[today++];
  periodWMASub += tempReal;
  periodWMASum += tempReal * 2.0;
  tempReal = inReal[today++];
  periodWMASub += tempReal;
  periodWMASum += tempReal * 3.0;
  trailingWMAValue = 0.0;
  /* Subsequent WMA value are evaluated by using
   * the DO_PRICE_WMA macro.
   */
  i = 34;
  do {
    tempReal = inReal[today++];
    periodWMASub += tempReal;
    periodWMASub -= trailingWMAValue;
    periodWMASum += tempReal * 4.0;
    trailingWMAValue = inReal[trailingWMAIdx++];
    smoothedValue = periodWMASum * 0.1;
    periodWMASum -= periodWMASub;
  } while (--i !== 0);
  /* Initialize the circular buffers used by the hilbert
   * transform logic.
   * A buffer is used for odd day and another for even days.
   * This minimize the number of memory access and floating point
   * operations needed (note also that by using static circular buffer,
   * no large dynamic memory allocation is needed for storing
   * intermediate calculation!).
   */
  hilbertIdx = 0;
  detrender_Odd[0] = 0.0;
  detrender_Odd[1] = 0.0;
  detrender_Odd[2] = 0.0;
  detrender_Even[0] = 0.0;
  detrender_Even[1] = 0.0;
  detrender_Even[2] = 0.0;
  detrender = 0.0;
  prev_detrender_Odd = 0.0;
  prev_detrender_Even = 0.0;
  prev_detrender_input_Odd = 0.0;
  prev_detrender_input_Even = 0.0;
  Q1_Odd[0] = 0.0;
  Q1_Odd[1] = 0.0;
  Q1_Odd[2] = 0.0;
  Q1_Even[0] = 0.0;
  Q1_Even[1] = 0.0;
  Q1_Even[2] = 0.0;
  Q1 = 0.0;
  prev_Q1_Odd = 0.0;
  prev_Q1_Even = 0.0;
  prev_Q1_input_Odd = 0.0;
  prev_Q1_input_Even = 0.0;
  jI_Odd[0] = 0.0;
  jI_Odd[1] = 0.0;
  jI_Odd[2] = 0.0;
  jI_Even[0] = 0.0;
  jI_Even[1] = 0.0;
  jI_Even[2] = 0.0;
  jI = 0.0;
  prev_jI_Odd = 0.0;
  prev_jI_Even = 0.0;
  prev_jI_input_Odd = 0.0;
  prev_jI_input_Even = 0.0;
  jQ_Odd[0] = 0.0;
  jQ_Odd[1] = 0.0;
  jQ_Odd[2] = 0.0;
  jQ_Even[0] = 0.0;
  jQ_Even[1] = 0.0;
  jQ_Even[2] = 0.0;
  jQ = 0.0;
  prev_jQ_Odd = 0.0;
  prev_jQ_Even = 0.0;
  prev_jQ_input_Odd = 0.0;
  prev_jQ_input_Even = 0.0;
  period = 0.0;
  outIdx = 0;
  prevQ2 = 0.0;
  prevI2 = prevQ2;
  Im = 0.0;
  Re = Im;
  I1ForEvenPrev3 = 0.0;
  I1ForOddPrev3 = I1ForEvenPrev3;
  I1ForEvenPrev2 = 0.0;
  I1ForOddPrev2 = I1ForEvenPrev2;
  smoothPeriod = 0.0;
  for (i = 0; i < 50; i += 1) {
    smoothPrice[i] = 0.0;
  }
  for (i = 0; i <= 50; i += 1) {
    rowPeriod[i] = 0;
  }
  /* The code is speed optimized and is most likely very
   * hard to follow if you do not already know well the
   * original algorithm.
   * To understadn better, it is strongly suggested to look
   * first at the Excel implementation in "test_MAMA.xls" included
   * in this package.
   */
  DCPhase = 0.0;
  while (today <= endIdx) {
    {
      const _a: number = 0.075, _b: number = period, _c: number = 0.54;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      adjustedPrevPeriod = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    todayValue = inReal[today];
    periodWMASub += todayValue;
    periodWMASub -= trailingWMAValue;
    periodWMASum += todayValue * 4.0;
    trailingWMAValue = inReal[trailingWMAIdx++];
    smoothedValue = periodWMASum * 0.1;
    periodWMASum -= periodWMASub;
    /* Remember the smoothedValue into the smoothPrice
     * circular buffer.
     */
    smoothPrice[smoothPrice_Idx] = smoothedValue;
    if (((today % 2) | 0) === 0) {
      /* Do the Hilbert Transforms for even price bar */
      hilbertTempReal = a * smoothedValue;
      detrender = -detrender_Even[hilbertIdx];
      detrender_Even[hilbertIdx] = hilbertTempReal;
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Even;
      prev_detrender_Even = b * prev_detrender_input_Even;
      detrender += prev_detrender_Even;
      prev_detrender_input_Even = smoothedValue;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      Q1 = -Q1_Even[hilbertIdx];
      Q1_Even[hilbertIdx] = hilbertTempReal;
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Even;
      prev_Q1_Even = b * prev_Q1_input_Even;
      Q1 += prev_Q1_Even;
      prev_Q1_input_Even = detrender;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForEvenPrev3;
      jI = -jI_Even[hilbertIdx];
      jI_Even[hilbertIdx] = hilbertTempReal;
      jI += hilbertTempReal;
      jI -= prev_jI_Even;
      prev_jI_Even = b * prev_jI_input_Even;
      jI += prev_jI_Even;
      prev_jI_input_Even = I1ForEvenPrev3;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      jQ = -jQ_Even[hilbertIdx];
      jQ_Even[hilbertIdx] = hilbertTempReal;
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Even;
      prev_jQ_Even = b * prev_jQ_input_Even;
      jQ += prev_jQ_Even;
      prev_jQ_input_Even = Q1;
      jQ *= adjustedPrevPeriod;
      if (++hilbertIdx === 3) {
        hilbertIdx = 0;
      }
      {
        const _a: number = 0.2, _b: number = Q1 + jI, _c: number = 0.8 * prevQ2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        Q2 = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = 0.2, _b: number = I1ForEvenPrev3 - jQ, _c: number = 0.8 * prevI2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        I2 = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* The variable I1 is the detrender delayed for
       * 3 price bars.
       *
       * Save the current detrender value for being
       * used by the "odd" logic later.
       */
      I1ForOddPrev3 = I1ForOddPrev2;
      I1ForOddPrev2 = detrender;
    } else {
      /* Do the Hilbert Transforms for odd price bar */
      hilbertTempReal = a * smoothedValue;
      detrender = -detrender_Odd[hilbertIdx];
      detrender_Odd[hilbertIdx] = hilbertTempReal;
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Odd;
      prev_detrender_Odd = b * prev_detrender_input_Odd;
      detrender += prev_detrender_Odd;
      prev_detrender_input_Odd = smoothedValue;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      Q1 = -Q1_Odd[hilbertIdx];
      Q1_Odd[hilbertIdx] = hilbertTempReal;
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Odd;
      prev_Q1_Odd = b * prev_Q1_input_Odd;
      Q1 += prev_Q1_Odd;
      prev_Q1_input_Odd = detrender;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForOddPrev3;
      jI = -jI_Odd[hilbertIdx];
      jI_Odd[hilbertIdx] = hilbertTempReal;
      jI += hilbertTempReal;
      jI -= prev_jI_Odd;
      prev_jI_Odd = b * prev_jI_input_Odd;
      jI += prev_jI_Odd;
      prev_jI_input_Odd = I1ForOddPrev3;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      jQ = -jQ_Odd[hilbertIdx];
      jQ_Odd[hilbertIdx] = hilbertTempReal;
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Odd;
      prev_jQ_Odd = b * prev_jQ_input_Odd;
      jQ += prev_jQ_Odd;
      prev_jQ_input_Odd = Q1;
      jQ *= adjustedPrevPeriod;
      {
        const _a: number = 0.2, _b: number = Q1 + jI, _c: number = 0.8 * prevQ2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        Q2 = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = 0.2, _b: number = I1ForOddPrev3 - jQ, _c: number = 0.8 * prevI2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        I2 = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* The varaiable I1 is the detrender delayed for
       * 3 price bars.
       *
       * Save the current detrender value for being
       * used by the "even" logic later.
       */
      I1ForEvenPrev3 = I1ForEvenPrev2;
      I1ForEvenPrev2 = detrender;
    }
    /* Adjust the period for next price bar */
    let _fma5: number;
    {
      const _a: number = I2, _b: number = prevI2, _c: number = Q2 * prevQ2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma5 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.8, _b: number = Re, _c: number = 0.2 * _fma5;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      Re = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.8, _b: number = Im, _c: number = 0.2 * (I2 * prevQ2 - Q2 * prevI2);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      Im = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    prevQ2 = Q2;
    prevI2 = I2;
    tempReal = period;
    if (Im !== 0.0 && Re !== 0.0) {
      period = 360.0 / (Math.atan(Im / Re) * rad2Deg);
    }
    tempReal2 = 1.5 * tempReal;
    if (period > tempReal2) {
      period = tempReal2;
    }
    tempReal2 = 0.67 * tempReal;
    if (period < tempReal2) {
      period = tempReal2;
    }
    if (period < 6) {
      period = 6;
    } else if (period > 50) {
      period = 50;
    }
    {
      const _a: number = 0.2, _b: number = period, _c: number = 0.8 * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      period = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.67, _b: number = smoothPeriod, _c: number = 0.33 * period;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      smoothPeriod = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* Compute Dominant Cycle Phase */
    DCPeriod = smoothPeriod + 0.5;
    /* A NaN period has no int value, and C leaves converting one undefined. */
    if (DCPeriod >= 0.0) {
      DCPeriodInt = (DCPeriod | 0);
    } else {
      DCPeriodInt = 0;
    }
    realPart = 0.0;
    imagPart = 0.0;
    row = DCPeriodInt;
    if (row > lastRow) {
      row = lastRow;
    }
    rowStart = ((row * row) | 0) - row;
    if (rowPeriod[row] !== DCPeriodInt) {
      rowPeriod[row] = DCPeriodInt;
      k = rowStart;
      for (i = 0; i < DCPeriodInt; i += 1) {
        tempReal = i * constDeg2RadBy360 / DCPeriodInt;
        sinCos[k + 1] = Math.cos(tempReal);
        sinCos[k] = Math.sin(tempReal);
        k += 2;
      }
    }
    /* idx is used to iterate for up to 50 of the last
     * value of smoothPrice.
     */
    idx = smoothPrice_Idx;
    k = rowStart;
    for (i = 0; i < DCPeriodInt; i += 1) {
      tempReal2 = smoothPrice[idx];
      realPart += sinCos[k] * tempReal2;
      imagPart += sinCos[k + 1] * tempReal2;
      k += 2;
      if (idx === 0) {
        idx = 50 - 1;
      } else {
        idx -= 1;
      }
    }
    tempReal = Math.abs(imagPart);
    if (tempReal > 0.0) {
      DCPhase = Math.atan(realPart / imagPart) * rad2Deg;
    } else if (tempReal <= 0.01) {
      if (realPart < 0.0) {
        DCPhase -= 90.0;
      } else if (realPart > 0.0) {
        DCPhase += 90.0;
      }
    }
    DCPhase += 90.0;
    /* Compensate for one bar lag of the weighted moving average */
    DCPhase += 360.0 / smoothPeriod;
    if (imagPart < 0.0) {
      DCPhase += 180.0;
    }
    if (DCPhase > 315.0) {
      DCPhase -= 360.0;
    }
    if (today >= startIdx) {
      outSine[outIdx] = Math.sin(DCPhase * deg2Rad);
      outLeadSine[outIdx++] = Math.sin((DCPhase + 45) * deg2Rad);
    }
    /* Ooof... let's do the next price bar now! */
    smoothPrice_Idx++;
    if (smoothPrice_Idx > maxIdx_smoothPrice) {
      smoothPrice_Idx = 0;
    }
    today += 1;
  }
  if (sinCos.length === 2550) {
    htSine_sinCos_slot = sinCos;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function htSinePositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  outSine: Float64Array,
  outLeadSine: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HT_SINE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HT_SINE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HT_SINE', startIdx, endIdx);
  }
  const guardStart = clampedStart('HT_SINE', startIdx, htSineLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('HT_SINE', 'real', inReal, guardInLen);
  }
  if (!(outSine instanceof Float64Array && outSine.length >= guardOutLen && outSine.length > 0 && Number.isInteger(outSine.length))) {
    requireOutput('HT_SINE', 'outSine', outSine, guardOutLen, Float64Array);
  }
  if (!(outLeadSine instanceof Float64Array && outLeadSine.length >= guardOutLen && outLeadSine.length > 0 && Number.isInteger(outLeadSine.length))) {
    requireOutput('HT_SINE', 'outLeadSine', outLeadSine, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outSine !== inRealF64 && overlaps(outSine, inRealF64)) {
    if (overlapsPartly(outSine, inRealF64)) {
      throw sharedMemory('HT_SINE', 'outSine', 'real');
    }
    inRealBody = outSine;
  }
  if (outLeadSine !== inRealF64 && overlaps(outLeadSine, inRealF64)) {
    if (overlapsPartly(outLeadSine, inRealF64)) {
      throw sharedMemory('HT_SINE', 'outLeadSine', 'real');
    }
    inRealBody = outLeadSine;
  }
  if (overlaps(outSine, outLeadSine)) {
    throw sharedMemory('HT_SINE', 'outSine', 'outLeadSine');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = htSineImpl(core, startIdx, endIdx, inRealBody, outBegIdx, outNBElement, outSine, outLeadSine);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HT_SINE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Hilbert Transform SineWave: derives the dominant-cycle phase from price and
 * emits its sine plus a 45-degree-lead sine. The two curves cross near cycle
 * turning points. outSine and outLeadSine crossing marks cycle turning points.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ht_sine](https://ta-lib.org/functions/ht_sine).
 *
 * `outSine[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link htSineLookback} is a success with empty outputs.
 *
 * @param real - Source price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link HtSineOptions}.
 * @returns `begIdx` and the values; see {@link HtSineResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type, two buffers
 *   sharing memory or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { htSine } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outSine, outLeadSine } = htSine(series);
 * console.log(outSine.length + ' values from bar ' + begIdx + ':');
 * console.log('outSine = [' + outSine[0]?.toFixed(4) + ', ..., ' + outSine[outSine.length - 1]?.toFixed(4) + ']');
 * console.log('outLeadSine = [' + outLeadSine[0]?.toFixed(4) + ', ..., ' + outLeadSine[outLeadSine.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`htDcphase`](https://ta-lib.org/functions/ht_dcphase)
 * @see [`htDcperiod`](https://ta-lib.org/functions/ht_dcperiod)
 * @see [`htPhasor`](https://ta-lib.org/functions/ht_phasor)
 * @see [`htTrendmode`](https://ta-lib.org/functions/ht_trendmode)
 * @see [`mama`](https://ta-lib.org/functions/mama)
 */
export function htSine(real: ArrayLike<number>, options?: HtSineOptions): HtSineResult {
  const o = htSineOptionsOf('HT_SINE', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('HT_SINE', 'real', real);
    }
  }
  const core = coreOf('HT_SINE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outSineArg = o.outSine;
  const outLeadSineArg = o.outLeadSine;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HT_SINE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HT_SINE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HT_SINE', startIdx, endIdx);
  }
  const guardStart = clampedStart('HT_SINE', startIdx, htSineLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('HT_SINE', 'real', inReal, guardInLen);
  }
  if (outSineArg !== undefined && !(outSineArg instanceof Float64Array && outSineArg.length >= guardOutLen && outSineArg.length > 0 && Number.isInteger(outSineArg.length))) {
    requireOutput('HT_SINE', 'outSine', outSineArg, guardOutLen, Float64Array);
  }
  if (outLeadSineArg !== undefined && !(outLeadSineArg instanceof Float64Array && outLeadSineArg.length >= guardOutLen && outLeadSineArg.length > 0 && Number.isInteger(outLeadSineArg.length))) {
    requireOutput('HT_SINE', 'outLeadSine', outLeadSineArg, guardOutLen, Float64Array);
  }
  const outSine = outSineArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSineArg;
  const outLeadSine = outLeadSineArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outLeadSineArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outSineArg !== undefined && inRealF64 === inReal && outSine !== inRealF64 && overlaps(outSine, inRealF64)) {
    if (overlapsPartly(outSine, inRealF64)) {
      throw sharedMemory('HT_SINE', 'outSine', 'real');
    }
    inRealBody = outSine;
  }
  if (outLeadSineArg !== undefined && inRealF64 === inReal && outLeadSine !== inRealF64 && overlaps(outLeadSine, inRealF64)) {
    if (overlapsPartly(outLeadSine, inRealF64)) {
      throw sharedMemory('HT_SINE', 'outLeadSine', 'real');
    }
    inRealBody = outLeadSine;
  }
  if (outSineArg !== undefined && outLeadSineArg !== undefined && overlaps(outSine, outLeadSine)) {
    throw sharedMemory('HT_SINE', 'outSine', 'outLeadSine');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = htSineImpl(core, startIdx, endIdx, inRealBody, outBegIdx, outNBElement, outSine, outLeadSine);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HT_SINE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outSine: count === outSine.length ? outSine : outSine.subarray(0, count), outLeadSine: count === outLeadSine.length ? outLeadSine : outLeadSine.subarray(0, count) };
}
