// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  PP       Peter Pudaite
 *  CF       Christo Fogelberg
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  120802 MF    Template creation.
 *  091503 PP    Reworked TA_SAR to allow customisation of more SAR params.
 *  092103 MF    Some changes related on first round of tests
 *  092303 PP    Minor bug fixes.
 *  122104 MF,CF Fix#1089506 for out-of-bound access to ep_temp.
 *  082726 MF,CC Answer a rejected minus_dm before reading ep_temp, not after:
 *               the read was of an uninitialised local.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { minusDmPositional } from '../batch/minusDm.ts';
import { PARAM_RANGES, sarextLookbackPositional, sarextOptionsOf } from '../shared/sarext.ts';
import type { SarextOptions, SarextResult, sarextLookback } from '../shared/sarext.ts';

/** @internal */
export function sarextImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInStartValue: number,
  optInOffsetOnReverse: number,
  optInAccelerationInitLong: number,
  optInAccelerationLong: number,
  optInAccelerationMaxLong: number,
  optInAccelerationInitShort: number,
  optInAccelerationShort: number,
  optInAccelerationMaxShort: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let isLong = 0;
  let todayIdx = 0;
  let outIdx = 0;
  const tempInt = new MInteger();
  let newHigh = 0;
  let newLow = 0;
  let prevHigh = 0;
  let prevLow = 0;
  let afLong = 0;
  let afShort = 0;
  let ep = 0;
  let sar = 0;
  const ep_temp = new Float64Array(1);
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInStartValue === Core.REAL_DEFAULT) {
    optInStartValue = 0.0;
  } else if ((optInStartValue = +optInStartValue, !(optInStartValue >= Core.REAL_MIN && optInStartValue <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInOffsetOnReverse === Core.REAL_DEFAULT) {
    optInOffsetOnReverse = 0.0;
  } else if ((optInOffsetOnReverse = +optInOffsetOnReverse, !(optInOffsetOnReverse >= 0e0 && optInOffsetOnReverse <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAccelerationInitLong === Core.REAL_DEFAULT) {
    optInAccelerationInitLong = 0.02;
  } else if ((optInAccelerationInitLong = +optInAccelerationInitLong, !(optInAccelerationInitLong >= 0e0 && optInAccelerationInitLong <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAccelerationLong === Core.REAL_DEFAULT) {
    optInAccelerationLong = 0.02;
  } else if ((optInAccelerationLong = +optInAccelerationLong, !(optInAccelerationLong >= 0e0 && optInAccelerationLong <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAccelerationMaxLong === Core.REAL_DEFAULT) {
    optInAccelerationMaxLong = 0.2;
  } else if ((optInAccelerationMaxLong = +optInAccelerationMaxLong, !(optInAccelerationMaxLong >= 0e0 && optInAccelerationMaxLong <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAccelerationInitShort === Core.REAL_DEFAULT) {
    optInAccelerationInitShort = 0.02;
  } else if ((optInAccelerationInitShort = +optInAccelerationInitShort, !(optInAccelerationInitShort >= 0e0 && optInAccelerationInitShort <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAccelerationShort === Core.REAL_DEFAULT) {
    optInAccelerationShort = 0.02;
  } else if ((optInAccelerationShort = +optInAccelerationShort, !(optInAccelerationShort >= 0e0 && optInAccelerationShort <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAccelerationMaxShort === Core.REAL_DEFAULT) {
    optInAccelerationMaxShort = 0.2;
  } else if ((optInAccelerationMaxShort = +optInAccelerationMaxShort, !(optInAccelerationMaxShort >= 0e0 && optInAccelerationMaxShort <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  /* > 0 indicates long. == 0 indicates short */
  /* This function is the same as TA_SAR, except that the caller has
   * greater control on the SAR dynamic and initial state.
   *
   * In additon, the TA_SAREXT returns negative values when the position
   * is short. This allow to distinguish when the SAR do actually reverse.
   */
  /* Implementation of the SAR has been a little bit open to interpretation
   * since Wilder (the original author) did not define a precise algorithm
   * on how to bootstrap the algorithm. Take any existing software application
   * and you will see slight variation on how the algorithm was adapted.
   *
   * What is the initial trade direction? Long or short?
   * ===================================================
   * The interpretation of what should be the initial SAR values is
   * open to interpretation, particularly since the caller to the function
   * does not specify the initial direction of the trade.
   *
   * In TA-Lib, the following default logic is used:
   *  - Calculate +DM and -DM between the first and
   *    second bar. The highest directional indication will
   *    indicate the assumed direction of the trade for the second
   *    price bar.
   *  - In the case of a tie between +DM and -DM,
   *    the direction is LONG by default.
   *
   * What is the initial "extreme point" and thus SAR?
   * =================================================
   * The following shows how different people took different approach:
   *  - Metastock use the first price bar high/low depending of
   *    the direction. No SAR is calculated for the first price
   *    bar.
   *  - Tradestation use the closing price of the second bar. No
   *    SAR are calculated for the first price bar.
   *  - Wilder (the original author) use the SIP from the
   *    previous trade (cannot be implement here since the
   *    direction and length of the previous trade is unknonw).
   *  - The Magazine TASC seems to follow Wilder approach which
   *    is not practical here.
   *
   * TA-Lib "consume" the first price bar and use its high/low as the
   * initial SAR of the second price bar. I found that approach to be
   * the closest to Wilders idea of having the first entry day use
   * the previous extreme point, except that here the extreme point is
   * derived solely from the first price bar. I found the same approach
   * to be used by Metastock.
   *
   *
   * Can I force the initial SAR?
   * ============================
   * Yes. Using the optInStartValue_0 parameter:
   *  optInStartValue_0 >  0 : SAR is long at optInStartValue_0.
   *  optInStartValue_0 <  0 : SAR is short at fabs(optInStartValue_0).
   *
   * And when optInStartValue_0 == 0, the logic is the same as for TA_SAR
   * (See previous two sections).
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   *
   * Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < 1) {
    startIdx = 1;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Check if the acceleration factors are being defined by the user.
   * Make sure the acceleration and maximum are coherent.
   * If not, correct the acceleration.
   * Default afLong = 0.02
   * Default afShort = 0.02
   */
  afLong = optInAccelerationInitLong;
  afShort = optInAccelerationInitShort;
  if (afLong > optInAccelerationMaxLong) {
    optInAccelerationInitLong = optInAccelerationMaxLong;
    afLong = optInAccelerationInitLong;
  }
  if (optInAccelerationLong > optInAccelerationMaxLong) {
    optInAccelerationLong = optInAccelerationMaxLong;
  }
  if (afShort > optInAccelerationMaxShort) {
    optInAccelerationInitShort = optInAccelerationMaxShort;
    afShort = optInAccelerationInitShort;
  }
  if (optInAccelerationShort > optInAccelerationMaxShort) {
    optInAccelerationShort = optInAccelerationMaxShort;
  }
  /* Initialise SAR calculations */
  if (optInStartValue === 0) {
    /* Default action */
    /* Identify if the initial direction is long or short.
     * (ep is just used as a temp buffer here, the name
     *  of the parameter is not significant).
     */
    const _xr0 = minusDmPositional(startIdx, startIdx, inHigh, inLow, 1, ep_temp, core);
    tempInt.value = _xr0.begIdx;
    tempInt.value = _xr0.count;
    if (ep_temp[0] > 0) {
      isLong = 0;
    } else {
      isLong = 1;
    }
  } else if (optInStartValue > 0) {
    /* Start Long */
    isLong = 1;
  } else {
    /* optInStartValue_0 < 0 => Start Short */
    isLong = 0;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  /* Write the first SAR. */
  todayIdx = startIdx;
  newHigh = inHigh[todayIdx - 1];
  newLow = inLow[todayIdx - 1];
  if (optInStartValue === 0) {
    /* Default action */
    if (isLong === 1) {
      ep = inHigh[todayIdx];
      sar = newLow;
    } else {
      ep = inLow[todayIdx];
      sar = newHigh;
    }
  } else if (optInStartValue > 0) {
    /* Start Long at specified value. */
    ep = inHigh[todayIdx];
    sar = optInStartValue;
  } else {
    /* if optInStartValue < 0 => Start Short at specified value. */
    ep = inLow[todayIdx];
    sar = Math.abs(optInStartValue);
  }
  /* Cheat on the newLow and newHigh for the
   * first iteration.
   */
  newLow = inLow[todayIdx];
  newHigh = inHigh[todayIdx];
  while (todayIdx <= endIdx) {
    prevLow = newLow;
    prevHigh = newHigh;
    newLow = inLow[todayIdx];
    newHigh = inHigh[todayIdx];
    todayIdx += 1;
    if (isLong === 1) {
      /* Switch to short if the low penetrates the SAR value. */
      if (newLow <= sar) {
        /* Switch and Overide the SAR with the ep */
        isLong = 0;
        sar = ep;
        /* Make sure the overide SAR is within
         * yesterday's and today's range.
         */
        if (sar < prevHigh) {
          sar = prevHigh;
        }
        if (sar < newHigh) {
          sar = newHigh;
        }
        /* Output the overide SAR */
        if (optInOffsetOnReverse !== 0.0) {
          sar += sar * optInOffsetOnReverse;
        }
        outReal[outIdx++] = -sar;
        /* Adjust afShort and ep */
        afShort = optInAccelerationInitShort;
        ep = newLow;
        /* Calculate the new SAR */
        {
          const _a: number = afShort, _b: number = ep - sar, _c: number = sar;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          sar = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        /* Make sure the new SAR is within
         * yesterday's and today's range.
         */
        if (sar < prevHigh) {
          sar = prevHigh;
        }
        if (sar < newHigh) {
          sar = newHigh;
        }
      } else {
        /* No switch */
        /* Output the SAR (was calculated in the previous iteration) */
        outReal[outIdx++] = sar;
        /* Adjust afLong and ep. */
        if (newHigh > ep) {
          ep = newHigh;
          afLong += optInAccelerationLong;
          if (afLong > optInAccelerationMaxLong) {
            afLong = optInAccelerationMaxLong;
          }
        }
        /* Calculate the new SAR */
        {
          const _a: number = afLong, _b: number = ep - sar, _c: number = sar;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          sar = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
        /* Make sure the new SAR is within
         * yesterday's and today's range.
         */
        if (sar > prevLow) {
          sar = prevLow;
        }
        if (sar > newLow) {
          sar = newLow;
        }
      }
    /* Switch to long if the high penetrates the SAR value. */
    } else if (newHigh >= sar) {
      /* Switch and Overide the SAR with the ep */
      isLong = 1;
      sar = ep;
      /* Make sure the overide SAR is within
       * yesterday's and today's range.
       */
      if (sar > prevLow) {
        sar = prevLow;
      }
      if (sar > newLow) {
        sar = newLow;
      }
      /* Output the overide SAR */
      if (optInOffsetOnReverse !== 0.0) {
        sar -= sar * optInOffsetOnReverse;
      }
      outReal[outIdx++] = sar;
      /* Adjust afLong and ep */
      afLong = optInAccelerationInitLong;
      ep = newHigh;
      /* Calculate the new SAR */
      {
        const _a: number = afLong, _b: number = ep - sar, _c: number = sar;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        sar = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* Make sure the new SAR is within
       * yesterday's and today's range.
       */
      if (sar > prevLow) {
        sar = prevLow;
      }
      if (sar > newLow) {
        sar = newLow;
      }
    } else {
      /* No switch */
      /* Output the SAR (was calculated in the previous iteration) */
      outReal[outIdx++] = -sar;
      /* Adjust afShort and ep. */
      if (newLow < ep) {
        ep = newLow;
        afShort += optInAccelerationShort;
        if (afShort > optInAccelerationMaxShort) {
          afShort = optInAccelerationMaxShort;
        }
      }
      /* Calculate the new SAR */
      {
        const _a: number = afShort, _b: number = ep - sar, _c: number = sar;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        sar = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* Make sure the new SAR is within
       * yesterday's and today's range.
       */
      if (sar < prevHigh) {
        sar = prevHigh;
      }
      if (sar < newHigh) {
        sar = newHigh;
      }
    }
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function sarextPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInStartValue: number,
  optInOffsetOnReverse: number,
  optInAccelerationInitLong: number,
  optInAccelerationLong: number,
  optInAccelerationMaxLong: number,
  optInAccelerationInitShort: number,
  optInAccelerationShort: number,
  optInAccelerationMaxShort: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SAREXT', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SAREXT', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInStartValue !== 'number') {
    optInStartValue = requireReal('SAREXT', 'startValue', optInStartValue);
  }
  if (typeof optInOffsetOnReverse !== 'number') {
    optInOffsetOnReverse = requireReal('SAREXT', 'offsetOnReverse', optInOffsetOnReverse);
  }
  if (typeof optInAccelerationInitLong !== 'number') {
    optInAccelerationInitLong = requireReal('SAREXT', 'accelerationInitLong', optInAccelerationInitLong);
  }
  if (typeof optInAccelerationLong !== 'number') {
    optInAccelerationLong = requireReal('SAREXT', 'accelerationLong', optInAccelerationLong);
  }
  if (typeof optInAccelerationMaxLong !== 'number') {
    optInAccelerationMaxLong = requireReal('SAREXT', 'accelerationMaxLong', optInAccelerationMaxLong);
  }
  if (typeof optInAccelerationInitShort !== 'number') {
    optInAccelerationInitShort = requireReal('SAREXT', 'accelerationInitShort', optInAccelerationInitShort);
  }
  if (typeof optInAccelerationShort !== 'number') {
    optInAccelerationShort = requireReal('SAREXT', 'accelerationShort', optInAccelerationShort);
  }
  if (typeof optInAccelerationMaxShort !== 'number') {
    optInAccelerationMaxShort = requireReal('SAREXT', 'accelerationMaxShort', optInAccelerationMaxShort);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SAREXT', startIdx, endIdx);
  }
  const guardLookback = sarextLookbackPositional(optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort, core);
  if (guardLookback < 0) {
    throw rejectedParams('SAREXT', PARAM_RANGES, optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SAREXT', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SAREXT', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('SAREXT', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('SAREXT', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('SAREXT', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sarextImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SAREXT', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Extended Parabolic SAR (stop and reverse) giving the caller full control over
 * the initial state and separate acceleration factors for long and short
 * positions. Unlike SAR, it returns negative values while short so reversals are
 * distinguishable. Sign flip of the output marks a trend reversal (positive=long
 * stop, negative=short stop).
 *
 * Formula and more info at
 * [ta-lib.org/functions/sarext](https://ta-lib.org/functions/sarext).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link sarextLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SarextOptions}.
 * @returns `begIdx` and the values; see {@link SarextResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, a real parameter that is not
 *   a number, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type or a buffer sharing memory
 *   with a `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { sarext } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = sarext({ high, low }, {
 *   startValue: 0,
 *   offsetOnReverse: 0,
 *   accelerationInitLong: 0.02,
 *   accelerationLong: 0.02,
 *   accelerationMaxLong: 0.2,
 *   accelerationInitShort: 0.02,
 *   accelerationShort: 0.02,
 *   accelerationMaxShort: 0.2,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sar`](https://ta-lib.org/functions/sar)
 * @see [`minusDm`](https://ta-lib.org/functions/minus_dm)
 */
export function sarext(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SarextOptions): SarextResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('SAREXT', 'prices', prices);
  }
  const o = sarextOptionsOf('SAREXT', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('SAREXT', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('SAREXT', 'prices.low', prices.low);
    }
  }
  let optInStartValue = orDefault(o.startValue, Core.REAL_DEFAULT);
  let optInOffsetOnReverse = orDefault(o.offsetOnReverse, Core.REAL_DEFAULT);
  let optInAccelerationInitLong = orDefault(o.accelerationInitLong, Core.REAL_DEFAULT);
  let optInAccelerationLong = orDefault(o.accelerationLong, Core.REAL_DEFAULT);
  let optInAccelerationMaxLong = orDefault(o.accelerationMaxLong, Core.REAL_DEFAULT);
  let optInAccelerationInitShort = orDefault(o.accelerationInitShort, Core.REAL_DEFAULT);
  let optInAccelerationShort = orDefault(o.accelerationShort, Core.REAL_DEFAULT);
  let optInAccelerationMaxShort = orDefault(o.accelerationMaxShort, Core.REAL_DEFAULT);
  const core = coreOf('SAREXT', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SAREXT', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SAREXT', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInStartValue !== 'number') {
    optInStartValue = requireReal('SAREXT', 'startValue', optInStartValue);
  }
  if (typeof optInOffsetOnReverse !== 'number') {
    optInOffsetOnReverse = requireReal('SAREXT', 'offsetOnReverse', optInOffsetOnReverse);
  }
  if (typeof optInAccelerationInitLong !== 'number') {
    optInAccelerationInitLong = requireReal('SAREXT', 'accelerationInitLong', optInAccelerationInitLong);
  }
  if (typeof optInAccelerationLong !== 'number') {
    optInAccelerationLong = requireReal('SAREXT', 'accelerationLong', optInAccelerationLong);
  }
  if (typeof optInAccelerationMaxLong !== 'number') {
    optInAccelerationMaxLong = requireReal('SAREXT', 'accelerationMaxLong', optInAccelerationMaxLong);
  }
  if (typeof optInAccelerationInitShort !== 'number') {
    optInAccelerationInitShort = requireReal('SAREXT', 'accelerationInitShort', optInAccelerationInitShort);
  }
  if (typeof optInAccelerationShort !== 'number') {
    optInAccelerationShort = requireReal('SAREXT', 'accelerationShort', optInAccelerationShort);
  }
  if (typeof optInAccelerationMaxShort !== 'number') {
    optInAccelerationMaxShort = requireReal('SAREXT', 'accelerationMaxShort', optInAccelerationMaxShort);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SAREXT', startIdx, endIdx);
  }
  const guardLookback = sarextLookbackPositional(optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort, core);
  if (guardLookback < 0) {
    throw rejectedParams('SAREXT', PARAM_RANGES, optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SAREXT', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SAREXT', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('SAREXT', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('SAREXT', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('SAREXT', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sarextImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SAREXT', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
