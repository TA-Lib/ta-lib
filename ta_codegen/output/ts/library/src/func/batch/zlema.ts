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
 *  090426 MF,CC  Initial version (#347).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC  Fix #690. Faster: each output from the one two bars back.
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, zlemaLookbackPositional, zlemaOptionsOf } from '../shared/zlema.ts';
import type { ZlemaOptions, ZlemaResult, zlemaLookback } from '../shared/zlema.ts';

/* Using zlema_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function zlemaImpl(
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
  let emaBeta = 0;
  let backMA = 0;
  let emaBeta2 = 0;
  let held = 0;
  let emaK = 0;
  let emaBackK = 0;
  let tempReal = 0;
  let tempK = 0;
  let newMA = 0;
  let i = 0;
  let today = 0;
  let trailingIdx = 0;
  let outIdx = 0;
  let lag = 0;
  let lookbackTotal = 0;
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
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  emaBeta2 = emaBeta * emaBeta;
  emaBackK = 1.0 - emaBeta2;
  emaK = emaBackK / (1.0 + emaBeta);
  emaBackK = emaBackK - emaK;
  lag = (((optInTimePeriod - 1) / 2) | 0);
  lookbackTotal = zlemaLookbackPositional(optInTimePeriod, core);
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
    trailingIdx = 0;
    today = lag;
    prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
    today += 1;
    trailingIdx += 1;
  } else {
    trailingIdx = startIdx - lookbackTotal;
    today = trailingIdx + lag;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
      today += 1;
      trailingIdx += 1;
    }
    prevMA = tempReal / optInTimePeriod;
  }
  held = emaBeta * prevMA;
  backMA = emaBeta * 0.0;
  while (today <= startIdx) {
    tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      newMA = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    backMA = prevMA;
    prevMA = newMA;
    today += 1;
    trailingIdx += 1;
  }
  outReal[0] = prevMA;
  outIdx = 1;
  while (today < endIdx) {
    tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      backMA = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    held = emaBackK * tempReal;
    tempReal = 2.0 * inReal[today + 1] - inReal[trailingIdx + 1];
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevMA = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    held = emaBackK * tempReal;
    outReal[outIdx] = backMA;
    outReal[outIdx + 1] = prevMA;
    outIdx += 2;
    today += 2;
    trailingIdx += 2;
  }
  if (today <= endIdx) {
    tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
    tempK = emaK * tempReal;
    backMA = fma(emaBeta2, backMA, held + tempK);
    outReal[outIdx++] = backMA;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function zlemaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ZLEMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ZLEMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ZLEMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ZLEMA', startIdx, endIdx);
  }
  const guardLookback = zlemaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ZLEMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ZLEMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ZLEMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('ZLEMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = zlemaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ZLEMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * ZLEMA applies an [`EMA`](https://ta-lib.org/functions/ema) to de-lagged prices
 * so it responds to trend changes sooner than a standard EMA. The Zero-Lag
 * Exponential Moving Average feeds the EMA a series that extrapolates price
 * forward by the EMA's own lag, cancelling that lag to first order. It tracks a
 * trend far more closely than an EMA of the same length, at the cost of
 * overshooting sharp reversals — the extrapolation keeps pushing in the old
 * direction for a few bars. Read it as an EMA that turns sooner: crossings of
 * price and average, and changes in its slope, arrive earlier than the equivalent
 * EMA signal, and its overshoot after a spike is a property of the filter rather
 * than a move in the market. ZLEMA is also selectable as a moving-average type
 * (`MAType.ZLEMA`) wherever an `maType` parameter is accepted
 * ([`MA`](https://ta-lib.org/functions/ma),
 * [`BBANDS`](https://ta-lib.org/functions/bbands),
 * [`STOCH`](https://ta-lib.org/functions/stoch),
 * [`MACDEXT`](https://ta-lib.org/functions/macdext), ...).
 *
 * Formula and more info at
 * [ta-lib.org/functions/zlema](https://ta-lib.org/functions/zlema).
 *
 * **Notes**
 * - **The paper this indicator is usually credited to describes a different
 *   filter.** Ehlers and Way's *Zero Lag (Well, Almost)* specifies an
 *   error-correcting EMA with a per-bar gain search; neither the de-lagged series
 *   nor the `(n-1)/2` lag appears anywhere in it. What TA-Lib ships here is the
 *   de-lagged-EMA construction published under the "zero lag" name by Tulip
 *   Indicators, pandas-ta, TradingView Pine and others, for which no primary
 *   source is traceable.
 * - `lag` **truncates**: `Integer((n-1)/2)`. For an even period that is one bar
 *   shorter than the round-to-nearest convention some descriptions use, which
 *   moves the whole line, not just its warm-up. Tulip Indicators, pandas-ta and
 *   Pine all truncate. R's TTR instead takes the lag as `(n+1)/2` without
 *   truncating, and for an even period interpolates between the two bars either
 *   side of it: a de-lag one to one and a half bars longer than this one, so its
 *   line stays apart from these values however long the series runs.
 * - The de-lag is computed as `2 * Price - Price[lag]` in one rounding, rather
 *   than the algebraically equal `Price + (Price - Price[lag])` that Tulip
 *   Indicators, TradingView Pine and the Wikipedia statement use. The second
 *   form's extra rounding is one unit in the last place of the larger price —
 *   negligible against the de-lagged value, except where that value nearly
 *   cancels. When price is near double its value `lag` bars ago the two forms
 *   differ by about 5e-12 relative, so expect that much disagreement against those
 *   implementations on a strongly trending series, and do not attribute it to the
 *   seed or the smoothing factor.
 * - Implementations disagree on how the inner EMA is seeded — TA-Lib uses its own
 *   EMA convention (the simple average of the first `n` de-lagged values), where
 *   Tulip Indicators seeds from a single raw price and so emits its first value
 *   earlier and converges to these values only after many bars. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, TA-Lib seeds it with the first de-lagged value instead.
 * - ZLEMA inherits EMA's unstable period rather than owning one:
 *   `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)` moves ZLEMA's first output
 *   too.
 * - A period of 1 performs no smoothing: the output is a copy of the input.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link zlemaLookback} is a success with empty outputs.
 *
 * @param real - Source price series, close by convention.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link ZlemaOptions}.
 * @returns `begIdx` and the values; see {@link ZlemaResult}. Each output is a view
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
 * import { zlema } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = zlema(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`dema`](https://ta-lib.org/functions/dema)
 * @see [`tema`](https://ta-lib.org/functions/tema)
 * @see [`hma`](https://ta-lib.org/functions/hma)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function zlema(real: ArrayLike<number>, options?: ZlemaOptions): ZlemaResult {
  const o = zlemaOptionsOf('ZLEMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('ZLEMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ZLEMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ZLEMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ZLEMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ZLEMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ZLEMA', startIdx, endIdx);
  }
  const guardLookback = zlemaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ZLEMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ZLEMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ZLEMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ZLEMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = zlemaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ZLEMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
