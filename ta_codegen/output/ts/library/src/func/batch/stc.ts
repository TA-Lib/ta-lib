// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* Schaff Trend Cycle, created by Doug Schaff (FX-Strategy.com), who released
 * its code in "Releasing the Code to the Schaff Trend Cycle", FXStreet.com,
 * February 15, 2008,
 * https://web.archive.org/web/20090418215759/mediaserver.fxstreet.com/Reports/99afdb5f-d41d-4a2c-802c-f5d787df886c/ebfbf387-4b27-4a0f-848c-039f4ab77c00.pdf
 *
 * List of contributors:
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
 *  092926 MF,CC  Initial version (#478).
 *  100726 MF,CC  #492. The Auto rule takes the bars the shorter EMA count gives up.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, stcLookbackPositional, stcOptionsOf } from '../shared/stc.ts';
import type { StcOptions, StcResult, stcLookback } from '../shared/stc.ts';

let stc_lineRing_slot: Float64Array | null = null;
let stc_lineSufHi_slot: Float64Array | null = null;
let stc_lineSufLo_slot: Float64Array | null = null;
let stc_pfRing_slot: Float64Array | null = null;
let stc_pfSufHi_slot: Float64Array | null = null;
let stc_pfSufLo_slot: Float64Array | null = null;

/** @internal */
export function stcImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInCyclePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let lineRing!: Float64Array;
  let lineRing_Idx = 0;
  let maxIdx_lineRing = 0;
  let lineSufHi!: Float64Array;
  let lineSufLo!: Float64Array;
  let pfRing!: Float64Array;
  let pfRing_Idx = 0;
  let maxIdx_pfRing = 0;
  let pfSufHi!: Float64Array;
  let pfSufLo!: Float64Array;
  let prevFast = 0;
  let prevSlow = 0;
  let fastK = 0;
  let slowK = 0;
  let tempReal = 0;
  let lineValue = 0;
  let fastBeta = 0;
  let slowBeta = 0;
  let lowest = 0;
  let highest = 0;
  let range = 0;
  let frac1 = 0;
  let frac2 = 0;
  let pf = 0;
  let pff = 0;
  let lineHi = 0;
  let lineLo = 0;
  let pfHi = 0;
  let pfLo = 0;
  let sufHi = 0;
  let sufLo = 0;
  let i = 0;
  let today = 0;
  let fastToday = 0;
  let lineStart = 0;
  let outIdx = 0;
  let tempInteger = 0;
  let lookbackTotal = 0;
  let lookbackSlow = 0;
  let lastIdx = 0;
  let nLine = 0;
  let nPF = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 23;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 50;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInCyclePeriod === Core.INTEGER_DEFAULT) {
    optInCyclePeriod = 10;
  } else if (optInCyclePeriod < 2 || optInCyclePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod < optInFastPeriod) {
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  lookbackTotal = stcLookbackPositional(optInFastPeriod, optInSlowPeriod, optInCyclePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  fastBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  fastK = 1.0 - fastBeta;
  if (fastBeta < 0.5) {
    fastBeta = 1.0 - fastK;
  }
  slowBeta = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  slowK = 1.0 - slowBeta;
  if (slowBeta < 0.5) {
    slowBeta = 1.0 - slowK;
  }
  /* Rolling extrema, van Herk / Gil-Werman: the window ending in slot j is
   * the current block's prefix extremum joined with the previous block's
   * suffix extremum from slot j+1. The extrema are exact, so the output must
   * stay bit-identical to a full rescan of each window.
   */
  if (optInCyclePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod <= 256) {
    lineRing = stc_lineRing_slot ?? new Float64Array(256);
    stc_lineRing_slot = null;
  } else {
    lineRing = new Float64Array(optInCyclePeriod);
  }
  if (lineRing.length < optInCyclePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_lineRing = optInCyclePeriod - 1;
  lineRing_Idx = 0;
  if (optInCyclePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod <= 256) {
    lineSufHi = stc_lineSufHi_slot ?? new Float64Array(256);
    stc_lineSufHi_slot = null;
  } else {
    lineSufHi = new Float64Array(optInCyclePeriod);
  }
  if (lineSufHi.length < optInCyclePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod <= 256) {
    lineSufLo = stc_lineSufLo_slot ?? new Float64Array(256);
    stc_lineSufLo_slot = null;
  } else {
    lineSufLo = new Float64Array(optInCyclePeriod);
  }
  if (lineSufLo.length < optInCyclePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod <= 256) {
    pfRing = stc_pfRing_slot ?? new Float64Array(256);
    stc_pfRing_slot = null;
  } else {
    pfRing = new Float64Array(optInCyclePeriod);
  }
  if (pfRing.length < optInCyclePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_pfRing = optInCyclePeriod - 1;
  pfRing_Idx = 0;
  if (optInCyclePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod <= 256) {
    pfSufHi = stc_pfSufHi_slot ?? new Float64Array(256);
    stc_pfSufHi_slot = null;
  } else {
    pfSufHi = new Float64Array(optInCyclePeriod);
  }
  if (pfSufHi.length < optInCyclePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInCyclePeriod <= 256) {
    pfSufLo = stc_pfSufLo_slot ?? new Float64Array(256);
    stc_pfSufLo_slot = null;
  } else {
    pfSufLo = new Float64Array(optInCyclePeriod);
  }
  if (pfSufLo.length < optInCyclePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  lastIdx = optInCyclePeriod - 1;
  /* The line is TA_MACD's: each SMA seed placed by its own EMA lookback, then
   * both EMAs advanced to lineStart, so that from lineStart on it is
   * TA_EMA(fast) - TA_EMA(slow), to rounding. That placement reads out of
   * bounds or skips bars unless ema_lookback(n) - n never decreases as n
   * grows. The chain is fed from
   * lineStart, not from the EMA seed: TA_FUNC_UNST_EMA then reaches only the
   * line, while TA_FUNC_UNST_STC moves the whole chain back and so warms the
   * line and both smoothers.
   */
  lookbackSlow = emaLookbackPositional(optInSlowPeriod, core);
  lineStart = startIdx - (lookbackTotal - lookbackSlow);
  /* The first-bar seed does not move with startIdx: both EMA start on
   * inReal[0]. The chain still starts at lineStart.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevSlow = inReal[0];
    prevFast = inReal[0];
    today = 1;
  } else {
    today = startIdx - lookbackTotal;
    tempReal = 0.0;
    i = optInSlowPeriod;
    while (i-- > 0) {
      tempReal += inReal[today++];
    }
    prevSlow = tempReal / optInSlowPeriod;
    fastToday = startIdx - lookbackTotal + (lookbackSlow - emaLookbackPositional(optInFastPeriod, core));
    prevFast = 0.0;
    i = optInFastPeriod;
    while (i-- > 0) {
      prevFast += inReal[fastToday++];
    }
    prevFast = prevFast / optInFastPeriod;
    while (today < fastToday) {
      tempReal = inReal[today++];
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  }
  while (today <= lineStart) {
    tempReal = inReal[today++];
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  /* A zero range holds the previous fraction (0.0 before any), and the test
   * is exact: in a sustained trend PF saturates at 100 and the second
   * range reaches exactly 0 while the output must stay at 100.
   */
  frac1 = 0.0;
  frac2 = 0.0;
  pf = 0.0;
  pff = 0.0;
  pfHi = 0.0;
  pfLo = 0.0;
  nPF = 0;
  lineValue = prevFast - prevSlow;
  lineRing[lineRing_Idx] = lineValue;
  lineRing_Idx++;
  if (lineRing_Idx > maxIdx_lineRing) {
    lineRing_Idx = 0;
  }
  lineHi = lineValue;
  lineLo = lineValue;
  nLine = 1;
  /* Warm-up, through startIdx inclusive. Each stage starts once its
   * window is full, and each smoother is seeded on its first input.
   */
  while (today <= startIdx) {
    tempReal = inReal[today];
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    lineValue = prevFast - prevSlow;
    nLine = nLine + 1;
    lineRing[lineRing_Idx] = lineValue;
    if (lineRing_Idx === 0) {
      lineHi = lineValue;
      lineLo = lineValue;
    } else {
      if (lineValue > lineHi) {
        lineHi = lineValue;
      }
      if (lineValue < lineLo) {
        lineLo = lineValue;
      }
    }
    highest = lineHi;
    lowest = lineLo;
    if (nLine >= optInCyclePeriod && lineRing_Idx < lastIdx) {
      tempReal = lineSufHi[lineRing_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = lineSufLo[lineRing_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    lineRing_Idx++;
    if (lineRing_Idx > maxIdx_lineRing) {
      lineRing_Idx = 0;
    }
    if (lineRing_Idx === 0) {
      sufHi = lineRing[lastIdx];
      sufLo = sufHi;
      lineSufHi[lastIdx] = sufHi;
      lineSufLo[lastIdx] = sufLo;
      i = lastIdx;
      while (i > 0) {
        i -= 1;
        tempReal = lineRing[i];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        lineSufHi[i] = sufHi;
        lineSufLo[i] = sufLo;
      }
    }
    if (nLine >= optInCyclePeriod) {
      range = highest - lowest;
      if (range > 0.0) {
        frac1 = (lineValue - lowest) / range * 100.0;
      }
      if (nPF === 0) {
        pf = frac1;
      } else {
        {
          const _a: number = 0.5, _b: number = frac1 - pf, _c: number = pf;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          pf = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      nPF = nPF + 1;
      pfRing[pfRing_Idx] = pf;
      if (pfRing_Idx === 0) {
        pfHi = pf;
        pfLo = pf;
      } else {
        if (pf > pfHi) {
          pfHi = pf;
        }
        if (pf < pfLo) {
          pfLo = pf;
        }
      }
      highest = pfHi;
      lowest = pfLo;
      if (nPF >= optInCyclePeriod && pfRing_Idx < lastIdx) {
        tempReal = pfSufHi[pfRing_Idx + 1];
        if (tempReal > highest) {
          highest = tempReal;
        }
        tempReal = pfSufLo[pfRing_Idx + 1];
        if (tempReal < lowest) {
          lowest = tempReal;
        }
      }
      pfRing_Idx++;
      if (pfRing_Idx > maxIdx_pfRing) {
        pfRing_Idx = 0;
      }
      if (pfRing_Idx === 0) {
        sufHi = pfRing[lastIdx];
        sufLo = sufHi;
        pfSufHi[lastIdx] = sufHi;
        pfSufLo[lastIdx] = sufLo;
        i = lastIdx;
        while (i > 0) {
          i -= 1;
          tempReal = pfRing[i];
          if (tempReal > sufHi) {
            sufHi = tempReal;
          }
          if (tempReal < sufLo) {
            sufLo = tempReal;
          }
          pfSufHi[i] = sufHi;
          pfSufLo[i] = sufLo;
        }
      }
      if (nPF >= optInCyclePeriod) {
        range = highest - lowest;
        if (range > 0.0) {
          frac2 = (pf - lowest) / range * 100.0;
        }
        if (nPF === optInCyclePeriod) {
          pff = frac2;
        } else {
          {
            const _a: number = 0.5, _b: number = frac2 - pff, _c: number = pff;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            pff = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
      }
    }
    today = today + 1;
  }
  outReal[0] = pff;
  outIdx = 1;
  while (today <= endIdx) {
    tempReal = inReal[today];
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    lineValue = prevFast - prevSlow;
    lineRing[lineRing_Idx] = lineValue;
    if (lineRing_Idx === 0) {
      lineHi = lineValue;
      lineLo = lineValue;
    } else {
      if (lineValue > lineHi) {
        lineHi = lineValue;
      }
      if (lineValue < lineLo) {
        lineLo = lineValue;
      }
    }
    highest = lineHi;
    lowest = lineLo;
    if (lineRing_Idx < lastIdx) {
      tempReal = lineSufHi[lineRing_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = lineSufLo[lineRing_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    lineRing_Idx++;
    if (lineRing_Idx > maxIdx_lineRing) {
      lineRing_Idx = 0;
    }
    if (lineRing_Idx === 0) {
      sufHi = lineRing[lastIdx];
      sufLo = sufHi;
      lineSufHi[lastIdx] = sufHi;
      lineSufLo[lastIdx] = sufLo;
      i = lastIdx;
      while (i > 0) {
        i -= 1;
        tempReal = lineRing[i];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        lineSufHi[i] = sufHi;
        lineSufLo[i] = sufLo;
      }
    }
    range = highest - lowest;
    if (range > 0.0) {
      frac1 = (lineValue - lowest) / range * 100.0;
    }
    {
      const _a: number = 0.5, _b: number = frac1 - pf, _c: number = pf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      pf = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    pfRing[pfRing_Idx] = pf;
    if (pfRing_Idx === 0) {
      pfHi = pf;
      pfLo = pf;
    } else {
      if (pf > pfHi) {
        pfHi = pf;
      }
      if (pf < pfLo) {
        pfLo = pf;
      }
    }
    highest = pfHi;
    lowest = pfLo;
    if (pfRing_Idx < lastIdx) {
      tempReal = pfSufHi[pfRing_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = pfSufLo[pfRing_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    pfRing_Idx++;
    if (pfRing_Idx > maxIdx_pfRing) {
      pfRing_Idx = 0;
    }
    if (pfRing_Idx === 0) {
      sufHi = pfRing[lastIdx];
      sufLo = sufHi;
      pfSufHi[lastIdx] = sufHi;
      pfSufLo[lastIdx] = sufLo;
      i = lastIdx;
      while (i > 0) {
        i -= 1;
        tempReal = pfRing[i];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        pfSufHi[i] = sufHi;
        pfSufLo[i] = sufLo;
      }
    }
    range = highest - lowest;
    if (range > 0.0) {
      frac2 = (pf - lowest) / range * 100.0;
    }
    {
      const _a: number = 0.5, _b: number = frac2 - pff, _c: number = pff;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      pff = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outReal[outIdx++] = pff;
    today = today + 1;
  }
  if (lineRing.length === 256) {
    stc_lineRing_slot = lineRing;
  }
  if (lineSufHi.length === 256) {
    stc_lineSufHi_slot = lineSufHi;
  }
  if (lineSufLo.length === 256) {
    stc_lineSufLo_slot = lineSufLo;
  }
  if (pfRing.length === 256) {
    stc_pfRing_slot = pfRing;
  }
  if (pfSufHi.length === 256) {
    stc_pfSufHi_slot = pfSufHi;
  }
  if (pfSufLo.length === 256) {
    stc_pfSufLo_slot = pfSufLo;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function stcPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInCyclePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('STC', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('STC', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInCyclePeriod !== 'number' || (optInCyclePeriod | 0) !== optInCyclePeriod) {
    optInCyclePeriod = requireInt32('STC', 'cyclePeriod', optInCyclePeriod);
  }
  if (optInCyclePeriod === 0) {
    optInCyclePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STC', startIdx, endIdx);
  }
  const guardLookback = stcLookbackPositional(optInFastPeriod, optInSlowPeriod, optInCyclePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('STC', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInCyclePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('STC', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('STC', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('STC', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stcImpl(core, startIdx, endIdx, inRealBody, optInFastPeriod, optInSlowPeriod, optInCyclePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STC', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Schaff Trend Cycle (Doug Schaff): a MACD line passed twice through a stochastic,
 * each pass smoothed by half. Bounded 0 to 100, read against 25 and 75: turning up
 * from below 25 is bullish, turning down from above 75 bearish.
 *
 * Formula and more info at
 * [ta-lib.org/functions/stc](https://ta-lib.org/functions/stc).
 *
 * **Notes**
 * - The smoothing factor is fixed at 0.5, as in Schaff's published code.
 * - The MACD line is TA-Lib's: both EMAs are seeded with a simple average over
 *   windows ending on the same bar. The published code runs the EMAs from the
 *   first bar of the data. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, both are seeded with the first bar.
 * - If the slow period is set smaller than the fast period, the two are swapped,
 *   as in `MACD`.
 * - Being recursive, an output depends on how much history precedes it. The
 *   unstable period warms the two smoothers; the EMA unstable period warms the
 *   MACD line.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link stcLookback} is a success with empty outputs.
 *
 * @param real - Input series (typically close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link StcOptions}.
 * @returns `begIdx` and the values; see {@link StcResult}. Each output is a view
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
 * import { stc } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = stc(series, {
 *   fastPeriod: 23,
 *   slowPeriod: 50,
 *   cyclePeriod: 10,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 */
export function stc(real: ArrayLike<number>, options?: StcOptions): StcResult {
  const o = stcOptionsOf('STC', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('STC', 'real', real);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInCyclePeriod = orDefault(o.cyclePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('STC', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('STC', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('STC', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInCyclePeriod !== 'number' || (optInCyclePeriod | 0) !== optInCyclePeriod) {
    optInCyclePeriod = requireInt32('STC', 'cyclePeriod', optInCyclePeriod);
  }
  if (optInCyclePeriod === 0) {
    optInCyclePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STC', startIdx, endIdx);
  }
  const guardLookback = stcLookbackPositional(optInFastPeriod, optInSlowPeriod, optInCyclePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('STC', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInCyclePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('STC', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('STC', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('STC', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stcImpl(core, startIdx, endIdx, inRealBody, optInFastPeriod, optInSlowPeriod, optInCyclePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STC', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
