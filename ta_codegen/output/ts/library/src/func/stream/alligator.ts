// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { rmaLookbackPositional } from '../shared/rma.ts';
import { PARAM_RANGES, alligatorLookbackPositional, alligatorOptionsOf } from '../shared/alligator.ts';
import type { AlligatorOptions, AlligatorResult } from '../shared/alligator.ts';
import type { alligator } from '../batch/alligator.ts';

/**** Streaming API *****/

/**
 * A live ALLIGATOR stream: one value per closed bar, bit-identical to
 * {@link alligator} over the same series. Open it with {@link alligatorOpen} or
 * {@link alligatorOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/alligator](https://ta-lib.org/functions/alligator).
 */
export class AlligatorStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInJawPeriod: number = 0;
  /** @internal */
  optInJawShift: number = 0;
  /** @internal */
  optInTeethPeriod: number = 0;
  /** @internal */
  optInTeethShift: number = 0;
  /** @internal */
  optInLipsPeriod: number = 0;
  /** @internal */
  optInLipsShift: number = 0;
  /** @internal */
  jaw: number = 0;
  /** @internal */
  jawAlpha: number = 0;
  /** @internal */
  jawBeta: number = 0;
  /** @internal */
  teeth: number = 0;
  /** @internal */
  teethAlpha: number = 0;
  /** @internal */
  teethBeta: number = 0;
  /** @internal */
  lips: number = 0;
  /** @internal */
  lipsAlpha: number = 0;
  /** @internal */
  lipsBeta: number = 0;
  /** @internal */
  cur_outJaw: number = 0;
  /** @internal */
  cur_outTeeth: number = 0;
  /** @internal */
  cur_outLips: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): AlligatorStream {
    return new AlligatorStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link alligator} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('ALLIGATOR advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link AlligatorOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: AlligatorOut): AlligatorOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ALLIGATOR update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ALLIGATOR update', 'AlligatorOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('ALLIGATOR update', !Number.isFinite(high) ? 'high' : 'low');
    }
    alligatorStepImpl(this, high, low);
    this.outRangeCount++;
    if (out === undefined) {
      out = new AlligatorOut();
    }
    out.outJaw = this.cur_outJaw;
    out.outTeeth = this.cur_outTeeth;
    out.outLips = this.cur_outLips;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link AlligatorOut}
   *   when omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: AlligatorOut): AlligatorOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ALLIGATOR peek', 'AlligatorOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('ALLIGATOR peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let medianPrice = 0;
    let cur_outJaw = 0;
    let cur_outLips = 0;
    let cur_outTeeth = 0;
    let jaw = sp.jaw;
    let lips = sp.lips;
    let teeth = sp.teeth;
    medianPrice = (inHigh + inLow) / 2.0;
    {
      const _a: number = sp.jawBeta, _b: number = jaw, _c: number = sp.jawAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      jaw = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.teethBeta, _b: number = teeth, _c: number = sp.teethAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      teeth = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.lipsBeta, _b: number = lips, _c: number = sp.lipsAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lips = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    cur_outJaw = jaw;
    cur_outTeeth = teeth;
    cur_outLips = lips;
    if (out === undefined) {
      out = new AlligatorOut();
    }
    out.outJaw = cur_outJaw;
    out.outTeeth = cur_outTeeth;
    out.outLips = cur_outLips;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link AlligatorOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: AlligatorOut): AlligatorOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ALLIGATOR value', 'AlligatorOut');
    }
    if (out === undefined) {
      out = new AlligatorOut();
    }
    out.outJaw = this.cur_outJaw;
    out.outTeeth = this.cur_outTeeth;
    out.outLips = this.cur_outLips;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): AlligatorStream {
    const c = new AlligatorStream(this.core);
    c.optInJawPeriod = this.optInJawPeriod;
    c.optInJawShift = this.optInJawShift;
    c.optInTeethPeriod = this.optInTeethPeriod;
    c.optInTeethShift = this.optInTeethShift;
    c.optInLipsPeriod = this.optInLipsPeriod;
    c.optInLipsShift = this.optInLipsShift;
    c.jaw = this.jaw;
    c.jawAlpha = this.jawAlpha;
    c.jawBeta = this.jawBeta;
    c.teeth = this.teeth;
    c.teethAlpha = this.teethAlpha;
    c.teethBeta = this.teethBeta;
    c.lips = this.lips;
    c.lipsAlpha = this.lipsAlpha;
    c.lipsBeta = this.lipsBeta;
    c.cur_outJaw = this.cur_outJaw;
    c.cur_outTeeth = this.cur_outTeeth;
    c.cur_outLips = this.cur_outLips;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one ALLIGATOR bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class AlligatorOut {
  /** Jaw: the slowest line, drawn ahead by the jaw shift. */
  outJaw: number = NaN;
  /** Teeth: the middle line, drawn ahead by the teeth shift. */
  outTeeth: number = NaN;
  /** Lips: the fastest line, drawn ahead by the lips shift. */
  outLips: number = NaN;
}

function alligatorStepImpl(sp: AlligatorStream, inHigh: number, inLow: number): void {
  let medianPrice = 0;
  medianPrice = (inHigh + inLow) / 2.0;
  {
    const _a: number = sp.jawBeta, _b: number = sp.jaw, _c: number = sp.jawAlpha * medianPrice;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    sp.jaw = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.teethBeta, _b: number = sp.teeth, _c: number = sp.teethAlpha * medianPrice;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    sp.teeth = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.lipsBeta, _b: number = sp.lips, _c: number = sp.lipsAlpha * medianPrice;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    sp.lips = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  sp.cur_outJaw = sp.jaw;
  sp.cur_outTeeth = sp.teeth;
  sp.cur_outLips = sp.lips;
}

function alligatorOpenImpl(
  sp: AlligatorStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outJaw: Float64Array,
  outTeeth: Float64Array,
  outLips: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let today = 0;
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let medianPrice = 0;
  let periodTotal = 0;
  let jaw = 0;
  let jawAlpha = 0;
  let jawBeta = 0;
  let teeth = 0;
  let teethAlpha = 0;
  let teethBeta = 0;
  let lips = 0;
  let lipsAlpha = 0;
  let lipsBeta = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInJawPeriod === Core.INTEGER_DEFAULT) {
    optInJawPeriod = 13;
  } else if (optInJawPeriod < 1 || optInJawPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInJawShift === Core.INTEGER_DEFAULT) {
    optInJawShift = 8;
  } else if (optInJawShift < 0 || optInJawShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethPeriod === Core.INTEGER_DEFAULT) {
    optInTeethPeriod = 8;
  } else if (optInTeethPeriod < 1 || optInTeethPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethShift === Core.INTEGER_DEFAULT) {
    optInTeethShift = 5;
  } else if (optInTeethShift < 0 || optInTeethShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsPeriod === Core.INTEGER_DEFAULT) {
    optInLipsPeriod = 5;
  } else if (optInLipsPeriod < 1 || optInLipsPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsShift === Core.INTEGER_DEFAULT) {
    optInLipsShift = 3;
  } else if (optInLipsShift < 0 || optInLipsShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Return before touching anything, so that an input which stops short of
   * endIdx is never read past its end.
   */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Each leg is exactly TA_RMA over the median price, bit for bit: keep
   * rma.c's weights, seed order and one-statement step. Each seeds at its OWN
   * lookback before startIdx, so no leg moves when another leg's period
   * changes. A caller who wants the short legs converged sets
   * TA_FUNC_UNST_RMA.
   */
  jawBeta = (optInJawPeriod - 1) / optInJawPeriod;
  jawAlpha = 1.0 - jawBeta;
  teethBeta = (optInTeethPeriod - 1) / optInTeethPeriod;
  teethAlpha = 1.0 - teethBeta;
  lipsBeta = (optInLipsPeriod - 1) / optInLipsPeriod;
  lipsAlpha = 1.0 - lipsBeta;
  today = startIdx - rmaLookbackPositional(optInJawPeriod, core);
  periodTotal = 0.0;
  for (i = 0; i < optInJawPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  jaw = periodTotal / optInJawPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = jawBeta, _b: number = jaw, _c: number = jawAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      jaw = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = startIdx - rmaLookbackPositional(optInTeethPeriod, core);
  periodTotal = 0.0;
  for (i = 0; i < optInTeethPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  teeth = periodTotal / optInTeethPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = teethBeta, _b: number = teeth, _c: number = teethAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      teeth = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = startIdx - rmaLookbackPositional(optInLipsPeriod, core);
  periodTotal = 0.0;
  for (i = 0; i < optInLipsPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  lips = periodTotal / optInLipsPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = lipsBeta, _b: number = lips, _c: number = lipsAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lips = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  /* An output may be aliased onto inHigh or inLow: no store lands on a bar
   * still to be read.
   */
  outJaw[((0 * outStride) | 0)] = jaw;
  outTeeth[((0 * outStride) | 0)] = teeth;
  outLips[((0 * outStride) | 0)] = lips;
  outIdx = 1;
  while (today <= endIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
    {
      const _a: number = jawBeta, _b: number = jaw, _c: number = jawAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      jaw = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = teethBeta, _b: number = teeth, _c: number = teethAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      teeth = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = lipsBeta, _b: number = lips, _c: number = lipsAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lips = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outJaw[((outIdx * outStride) | 0)] = jaw;
    outTeeth[((outIdx * outStride) | 0)] = teeth;
    outLips[((outIdx * outStride) | 0)] = lips;
    outIdx += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.optInJawPeriod = optInJawPeriod;
  sp.optInJawShift = optInJawShift;
  sp.optInTeethPeriod = optInTeethPeriod;
  sp.optInTeethShift = optInTeethShift;
  sp.optInLipsPeriod = optInLipsPeriod;
  sp.optInLipsShift = optInLipsShift;
  sp.jaw = jaw;
  sp.jawAlpha = jawAlpha;
  sp.jawBeta = jawBeta;
  sp.teeth = teeth;
  sp.teethAlpha = teethAlpha;
  sp.teethBeta = teethBeta;
  sp.lips = lips;
  sp.lipsAlpha = lipsAlpha;
  sp.lipsBeta = lipsBeta;
  sp.cur_outJaw = outJaw[(outNBElement.value - 1) * outStride];
  sp.cur_outTeeth = outTeeth[(outNBElement.value - 1) * outStride];
  sp.cur_outLips = outLips[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function alligatorOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outJaw: Float64Array,
  outTeeth: Float64Array,
  outLips: Float64Array,
): AlligatorStream {
  const sp = AlligatorStream.of(core);
  const retCode = alligatorOpenImpl(sp, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ALLIGATOR openAndFill', inHigh.length, startIdx, alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core));
  }
  if (retCode === RetCode.BAD_PARAM && alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core) < 0) {
    throw rejectedParams('ALLIGATOR openAndFill', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  throw streamFailure('ALLIGATOR openAndFill', retCode);
}

/** @internal */
export function alligatorOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
): AlligatorStream {
  const sp = AlligatorStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outJaw = new Float64Array(1);
  const sink_outTeeth = new Float64Array(1);
  const sink_outLips = new Float64Array(1);
  const retCode = alligatorOpenImpl(sp, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, sink_outJaw, sink_outTeeth, sink_outLips, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ALLIGATOR open', inHigh.length, startIdx, alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core));
  }
  if (retCode === RetCode.BAD_PARAM && alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core) < 0) {
    throw rejectedParams('ALLIGATOR open', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  throw streamFailure('ALLIGATOR open', retCode);
}

/** @internal */
export function alligatorOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  core: Core = Core.DEFAULT,
): AlligatorStream {
  optInJawPeriod = requireInt32('ALLIGATOR open', 'jawPeriod', optInJawPeriod);
  optInJawShift = requireInt32('ALLIGATOR open', 'jawShift', optInJawShift);
  optInTeethPeriod = requireInt32('ALLIGATOR open', 'teethPeriod', optInTeethPeriod);
  optInTeethShift = requireInt32('ALLIGATOR open', 'teethShift', optInTeethShift);
  optInLipsPeriod = requireInt32('ALLIGATOR open', 'lipsPeriod', optInLipsPeriod);
  optInLipsShift = requireInt32('ALLIGATOR open', 'lipsShift', optInLipsShift);
  requireArgument('ALLIGATOR open', 'prices.high', inHigh);
  requireHistory('ALLIGATOR open', 'prices.high', inHigh.length);
  requireArgument('ALLIGATOR open', 'prices.low', inLow);
  requireHistoryLength('ALLIGATOR open', 'prices.low', inLow.length, inHigh.length);
  return alligatorOpenInternal(core, float64(inHigh), float64(inLow), 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
}

/** @internal */
export function alligatorOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outJaw: Float64Array,
  outTeeth: Float64Array,
  outLips: Float64Array,
  core: Core = Core.DEFAULT,
): AlligatorStream {
  optInJawPeriod = requireInt32('ALLIGATOR openAndFill', 'jawPeriod', optInJawPeriod);
  optInJawShift = requireInt32('ALLIGATOR openAndFill', 'jawShift', optInJawShift);
  optInTeethPeriod = requireInt32('ALLIGATOR openAndFill', 'teethPeriod', optInTeethPeriod);
  optInTeethShift = requireInt32('ALLIGATOR openAndFill', 'teethShift', optInTeethShift);
  optInLipsPeriod = requireInt32('ALLIGATOR openAndFill', 'lipsPeriod', optInLipsPeriod);
  optInLipsShift = requireInt32('ALLIGATOR openAndFill', 'lipsShift', optInLipsShift);
  requireArgument('ALLIGATOR openAndFill', 'prices.high', inHigh);
  requireHistory('ALLIGATOR openAndFill', 'prices.high', inHigh.length);
  requireArgument('ALLIGATOR openAndFill', 'prices.low', inLow);
  const guardLookback = alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (guardLookback < 0) {
    throw rejectedParams('ALLIGATOR openAndFill', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  const guardOutLen = openFillCount('ALLIGATOR openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ALLIGATOR openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('ALLIGATOR openAndFill', 'outJaw', outJaw, guardOutLen, Float64Array);
  requireOutput('ALLIGATOR openAndFill', 'outTeeth', outTeeth, guardOutLen, Float64Array);
  requireOutput('ALLIGATOR openAndFill', 'outLips', outLips, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outJaw.buffer === inHighF64.buffer && outJaw.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'prices.high');
  }
  if (outJaw.buffer === inLowF64.buffer && outJaw.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'prices.low');
  }
  if (outTeeth.buffer === inHighF64.buffer && outTeeth.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outTeeth', 'prices.high');
  }
  if (outTeeth.buffer === inLowF64.buffer && outTeeth.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outTeeth', 'prices.low');
  }
  if (outLips.buffer === inHighF64.buffer && outLips.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outLips', 'prices.high');
  }
  if (outLips.buffer === inLowF64.buffer && outLips.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outLips', 'prices.low');
  }
  if (outJaw.buffer === outTeeth.buffer && outJaw.byteOffset === outTeeth.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'outTeeth');
  }
  if (outJaw.buffer === outLips.buffer && outJaw.byteOffset === outLips.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'outLips');
  }
  if (outTeeth.buffer === outLips.buffer && outTeeth.byteOffset === outLips.byteOffset) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outTeeth', 'outLips');
  }
  if (guardOutLen > 0 && overlaps(outJaw, inHighF64)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outJaw, inLowF64)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outTeeth, inHighF64)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outTeeth', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outTeeth, inLowF64)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outTeeth', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outLips, inHighF64)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outLips', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outLips, inLowF64)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outLips', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outJaw, outTeeth)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'outTeeth');
  }
  if (guardOutLen > 0 && overlaps(outJaw, outLips)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outJaw', 'outLips');
  }
  if (guardOutLen > 0 && overlaps(outTeeth, outLips)) {
    throw sharedMemory('ALLIGATOR openAndFill', 'outTeeth', 'outLips');
  }
  return alligatorOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, new MInteger(), new MInteger(), outJaw, outTeeth, outLips);
}

/**
 * Opens a live ALLIGATOR stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link alligator} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AlligatorOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `alligatorLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or
 *   histories of different lengths.
 *
 * @example
 * ```ts
 * import { alligatorOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = alligatorOpen({ high, low }, {
 *   jawPeriod: 13,
 *   jawShift: 8,
 *   teethPeriod: 8,
 *   teethShift: 5,
 *   lipsPeriod: 5,
 *   lipsShift: 3,
 * });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function alligatorOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AlligatorOptions): AlligatorStream {
  requireArgument('ALLIGATOR open', 'prices', prices);
  const o = alligatorOptionsOf('ALLIGATOR open', options);
  const optInJawPeriod = orDefault(o.jawPeriod, Core.INTEGER_DEFAULT);
  const optInJawShift = orDefault(o.jawShift, Core.INTEGER_DEFAULT);
  const optInTeethPeriod = orDefault(o.teethPeriod, Core.INTEGER_DEFAULT);
  const optInTeethShift = orDefault(o.teethShift, Core.INTEGER_DEFAULT);
  const optInLipsPeriod = orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT);
  const optInLipsShift = orDefault(o.lipsShift, Core.INTEGER_DEFAULT);
  const core = coreOf('ALLIGATOR open', o.core);
  return alligatorOpenPositional(prices.high, prices.low, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
}

/**
 * {@link alligatorOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link alligator}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AlligatorOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link alligator} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `alligatorLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range, histories
 *   of different lengths or a buffer too short, of the wrong type or starting where
 *   another buffer or a `Float64Array` input starts, or, on a history long enough to
 *   open, one sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { alligatorOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outJaw,
 *   outTeeth,
 *   outLips,
 * } = alligatorOpenAndFill({ high, low }, {
 *   jawPeriod: 13,
 *   jawShift: 8,
 *   teethPeriod: 8,
 *   teethShift: 5,
 *   lipsPeriod: 5,
 *   lipsShift: 3,
 * });
 * // outJaw[k] is the value at bar begIdx + k
 * ```
 */
export function alligatorOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AlligatorOptions): AlligatorResult & { stream: AlligatorStream } {
  requireArgument('ALLIGATOR openAndFill', 'prices', prices);
  const o = alligatorOptionsOf('ALLIGATOR openAndFill', options);
  const optInJawPeriod = orDefault(o.jawPeriod, Core.INTEGER_DEFAULT);
  const optInJawShift = orDefault(o.jawShift, Core.INTEGER_DEFAULT);
  const optInTeethPeriod = orDefault(o.teethPeriod, Core.INTEGER_DEFAULT);
  const optInTeethShift = orDefault(o.teethShift, Core.INTEGER_DEFAULT);
  const optInLipsPeriod = orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT);
  const optInLipsShift = orDefault(o.lipsShift, Core.INTEGER_DEFAULT);
  const core = coreOf('ALLIGATOR openAndFill', o.core);
  const capacity = fillCapacity(alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core), prices.high, prices.low);
  const outJaw = o.outJaw === undefined ? new Float64Array(capacity) : o.outJaw;
  const outTeeth = o.outTeeth === undefined ? new Float64Array(capacity) : o.outTeeth;
  const outLips = o.outLips === undefined ? new Float64Array(capacity) : o.outLips;
  const stream = alligatorOpenAndFillPositional(prices.high, prices.low, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outJaw, outTeeth, outLips, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outJaw: range.count === outJaw.length ? outJaw : outJaw.subarray(0, range.count), outTeeth: range.count === outTeeth.length ? outTeeth : outTeeth.subarray(0, range.count), outLips: range.count === outLips.length ? outLips : outLips.subarray(0, range.count) };
}
