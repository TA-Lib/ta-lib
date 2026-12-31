// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { MaStream, maOpenInternal, maPeekTape, maStepTape, maTapeDetach, maTapeEvent } from '../stream/ma.ts';
import { PARAM_RANGES, mavpLookbackPositional, mavpOptionsOf } from '../shared/mavp.ts';
import type { MavpOptions, MavpResult } from '../shared/mavp.ts';
import type { mavp } from '../batch/mavp.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MAVP stream: one value per closed bar, bit-identical to {@link mavp} over
 * the same series. Open it with {@link mavpOpen} or {@link mavpOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mavp](https://ta-lib.org/functions/mavp).
 */
export class MavpStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInMinPeriod: number = 0;
  /** @internal */
  optInMaxPeriod: number = 0;
  /** @internal */
  optInMAType: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  tapeMask: number = 0;
  /** @internal */
  tapePos: number = 0;
  /** @internal */
  tape: Float64Array = new Float64Array(0);
  /** @internal */
  bank: MaStream[] = [];
  // Bank steps left before one lands on a maTapeEvent; 0 is always safe.
  /** @internal */
  bankEventCountdown: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): MavpStream {
    return new MavpStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link mavp} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.nextEvent - this.left);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.nextEvent - this.left > Core.INDEX_MAX) {
      throw streamFailure('MAVP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: series to be averaged.
   * @param periods - The bar's `periods` value: per-bar desired MA period.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number, periods: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(real) || !isNumber(periods)) {
      return +mavpUpdateEvent(this, real, periods);
    }
    mavpStepImpl(this, real, periods);
    this.left = left - 1;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: series to be averaged.
   * @param periods - The bar's `periods` value: per-bar desired MA period.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number, periods: number): number {
    if (!Number.isFinite(real) || !Number.isFinite(periods)) {
      throw nonFiniteBar('MAVP peek', !Number.isFinite(real) ? 'real' : 'periods');
    }
    const sp = this;
    const inReal = real;
    const inPeriods = periods;
    let cp = sp.optInMinPeriod;
    if (inPeriods > sp.optInMaxPeriod) {
      cp = sp.optInMaxPeriod;
    } else if (inPeriods >= sp.optInMinPeriod) {
      cp = inPeriods | 0;
    }
    const slot = cp - sp.optInMinPeriod;
    const cur_outReal = sp.bank.length === 0 ? mavpEvalWindow(sp, inReal, cp) : maPeekTape(sp.bank[slot], sp.tape, ((sp.tapePos + 1) & sp.tapeMask) + sp.tapeMask + 1, sp.tapeMask, inReal);
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): MavpStream {
    const c = new MavpStream(this.core);
    c.optInMinPeriod = this.optInMinPeriod;
    c.optInMaxPeriod = this.optInMaxPeriod;
    c.optInMAType = this.optInMAType;
    c.cur_outReal = this.cur_outReal;
    c.tapeMask = this.tapeMask;
    c.tapePos = this.tapePos;
    c.tape = this.tape.slice();
    c.bank = [];
    for (let bankIdx = 0; bankIdx < this.bank.length; bankIdx++) {
      c.bank.push(this.bank[bankIdx].clone());
    }
    c.bankEventCountdown = this.bankEventCountdown;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function mavpUpdateEvent(sp: MavpStream, real: number, periods: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MAVP update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real) || !Number.isFinite(periods)) {
    throw nonFiniteBar('MAVP update', !Number.isFinite(real) ? 'real' : 'periods');
  }
  mavpStepImpl(sp, real, periods);
  sp.left--;
  return sp.cur_outReal;
}

function mavpStepImpl(sp: MavpStream, inReal: number, inPeriods: number): void {
  if (sp.bank.length === 0) {
    let cp = sp.optInMinPeriod;
    if (inPeriods > sp.optInMaxPeriod) {
      cp = sp.optInMaxPeriod;
    } else if (inPeriods >= sp.optInMinPeriod) {
      cp = inPeriods | 0;
    }
    const v = mavpEvalWindow(sp, inReal, cp);
    sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;
    sp.tape[sp.tapePos] = inReal;
    sp.cur_outReal = v;
    return;
  }
  let cp = sp.optInMinPeriod;
  if (inPeriods > sp.optInMaxPeriod) {
    cp = sp.optInMaxPeriod;
  } else if (inPeriods >= sp.optInMinPeriod) {
    cp = inPeriods | 0;
  }
  const slot = cp - sp.optInMinPeriod;
  sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;
  sp.tape[sp.tapePos] = inReal;
  const tapeBase = sp.tapePos + sp.tapeMask + 1;
  for (let bankIdx = 0; bankIdx < sp.bank.length; bankIdx++) {
    const subValue = maStepTape(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask, inReal);
    if (bankIdx === slot) {
      sp.cur_outReal = subValue;
    }
  }
  if (sp.bankEventCountdown === 0) {
    sp.bankEventCountdown = mavpBankEvent(sp, tapeBase + 1);
  } else {
    sp.bankEventCountdown--;
  }
}

function mavpBankEvent(sp: MavpStream, tapeBase: number): number {
  let next = 2147483647;
  for (let bankIdx = 0; bankIdx < sp.bank.length; bankIdx++) {
    const n = maTapeEvent(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask);
    if (n < next) {
      next = n;
    }
  }
  return next;
}

function mavpTapeOpen(sp: MavpStream, inReal: Float64Array, historyLen: number, reach: number): void {
  let size = 1;
  while (size <= reach) {
    size <<= 1;
  }
  sp.tape = new Float64Array(size);
  sp.tapeMask = size - 1;
  for (let b = historyLen > size ? historyLen - size : 0; b < historyLen; b++) {
    sp.tape[b & sp.tapeMask] = inReal[b];
  }
  sp.tapePos = (historyLen - 1) & sp.tapeMask;
}

function mavpWindowMode(t: number): boolean {
  switch (t) {
    case MAType.ALMA:
    case MAType.DISABLED:
      return true;
    default:
      return false;
  }
}

let mavpWindow = new Float64Array(0);
const mavpValue = new Float64Array(1);

function mavpEvalWindow(sp: MavpStream, inReal: number, cp: number): number {
  const lb = maLookbackPositional(cp, sp.optInMAType as MAType, sp.core);
  if (mavpWindow.length < lb + 1) {
    mavpWindow = new Float64Array(lb + 1);
  }
  const win = mavpWindow;
  for (let i = 0; i < lb; i++) {
    win[i] = sp.tape[(sp.tapePos + sp.tapeMask + 2 - lb + i) & sp.tapeMask];
  }
  win[lb] = inReal;
  maPositional(lb, lb, win, cp, sp.optInMAType as MAType, mavpValue, sp.core);
  return mavpValue[0];
}

function mavpOpenImpl(
  sp: MavpStream,
  inReal: Float64Array,
  inPeriods: Float64Array,
  startIdx: number,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: number,
): RetCode {
  const core = sp.core;
  const historyLen = inReal.length;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inPeriods.length !== inReal.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInMinPeriod === Core.INTEGER_DEFAULT) {
    optInMinPeriod = 2;
  } else if (optInMinPeriod < 1 || optInMinPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMaxPeriod === Core.INTEGER_DEFAULT) {
    optInMaxPeriod = 30;
  } else if (optInMaxPeriod < 1 || optInMaxPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInMinPeriod > optInMaxPeriod) {
    return RetCode.BAD_PARAM;
  }
  if (historyLen < mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const lookbackTotal = maLookbackPositional(optInMaxPeriod, optInMAType as MAType, core);
  const subStart = startIdx < lookbackTotal ? lookbackTotal : startIdx;
  if (historyLen < subStart + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const nBank = optInMaxPeriod - optInMinPeriod + 1;
  let window = mavpWindowMode(optInMAType);
  if (optInMaxPeriod - optInMinPeriod + 1 < 12) {
    window = false;
  }
  if (window) {
    for (let bankIdx = 0; bankIdx < nBank; bankIdx++) {
      if (maLookbackPositional(optInMinPeriod + bankIdx, optInMAType as MAType, core) > lookbackTotal) {
        window = false;
        break;
      }
    }
  }
  if (window) {
    let cp = optInMinPeriod;
    if (inPeriods[historyLen - 1] > optInMaxPeriod) {
      cp = optInMaxPeriod;
    } else if (inPeriods[historyLen - 1] >= optInMinPeriod) {
      cp = inPeriods[historyLen - 1] | 0;
    }
    sp.optInMinPeriod = optInMinPeriod;
    sp.optInMaxPeriod = optInMaxPeriod;
    sp.optInMAType = optInMAType;
    sp.bank = [];
    mavpTapeOpen(sp, inReal, historyLen, lookbackTotal);
    const out1 = new Float64Array(1);
    maPositional(historyLen - 1, historyLen - 1, inReal, cp, optInMAType as MAType, out1, core);
    sp.cur_outReal = out1[0];
    sp.outRangeBegIdx = subStart;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (historyLen - subStart);
    return RetCode.SUCCESS;
  }
  const bank: MaStream[] = [];
  let reach = 0;
  for (let bankIdx = 0; bankIdx < nBank; bankIdx++) {
    const slotSub = maOpenInternal(core, inReal, subStart, optInMinPeriod + bankIdx, optInMAType as MAType);
    bank.push(slotSub);
    const slotReach = maTapeDetach(slotSub);
    if (slotReach > reach) {
      reach = slotReach;
    }
  }
  let cp = optInMinPeriod;
  if (inPeriods[historyLen - 1] > optInMaxPeriod) {
    cp = optInMaxPeriod;
  } else if (inPeriods[historyLen - 1] >= optInMinPeriod) {
    cp = inPeriods[historyLen - 1] | 0;
  }
  sp.optInMinPeriod = optInMinPeriod;
  sp.optInMaxPeriod = optInMaxPeriod;
  sp.optInMAType = optInMAType;
  sp.bank = bank;
  mavpTapeOpen(sp, inReal, historyLen, reach);
  sp.cur_outReal = bank[cp - optInMinPeriod].cur_outReal;
  sp.outRangeBegIdx = subStart;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - (historyLen - subStart);
  return RetCode.SUCCESS;
}

function mavpOpenAndFillImpl(
  sp: MavpStream,
  inReal: Float64Array,
  inPeriods: Float64Array,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  const core = sp.core;
  const historyLen = inReal.length;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inPeriods.length !== inReal.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInMinPeriod === Core.INTEGER_DEFAULT) {
    optInMinPeriod = 2;
  } else if (optInMinPeriod < 1 || optInMinPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMaxPeriod === Core.INTEGER_DEFAULT) {
    optInMaxPeriod = 30;
  } else if (optInMaxPeriod < 1 || optInMaxPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outReal.buffer === inReal.buffer && outReal.byteOffset === inReal.byteOffset) || (outReal.buffer === inPeriods.buffer && outReal.byteOffset === inPeriods.byteOffset)) {
    return RetCode.BAD_PARAM;
  }
  if (historyLen > mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core) && (overlaps(outReal, inReal) || overlaps(outReal, inPeriods))) {
    return RetCode.BAD_PARAM;
  }
  if (optInMinPeriod > optInMaxPeriod) {
    return RetCode.BAD_PARAM;
  }
  const lookbackTotal = maLookbackPositional(optInMaxPeriod, optInMAType as MAType, core);
  if (historyLen < lookbackTotal + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const nBank = optInMaxPeriod - optInMinPeriod + 1;
  let window = mavpWindowMode(optInMAType);
  if (optInMaxPeriod - optInMinPeriod + 1 < 12) {
    window = false;
  }
  if (window) {
    for (let bankIdx = 0; bankIdx < nBank; bankIdx++) {
      if (maLookbackPositional(optInMinPeriod + bankIdx, optInMAType as MAType, core) > lookbackTotal) {
        window = false;
        break;
      }
    }
  }
  if (window) {
    const run = new Float64Array(historyLen - lookbackTotal);
    let t1 = 0;
    for (let t = lookbackTotal; t < historyLen; t = t1 + 1) {
      let cp = optInMinPeriod;
      if (inPeriods[t] > optInMaxPeriod) {
        cp = optInMaxPeriod;
      } else if (inPeriods[t] >= optInMinPeriod) {
        cp = inPeriods[t] | 0;
      }
      for (t1 = t; t1 + 1 < historyLen; t1++) {
        let cp2 = optInMinPeriod;
        if (inPeriods[t1 + 1] > optInMaxPeriod) {
          cp2 = optInMaxPeriod;
        } else if (inPeriods[t1 + 1] >= optInMinPeriod) {
          cp2 = inPeriods[t1 + 1] | 0;
        }
        if (cp2 !== cp) {
          break;
        }
      }
      maPositional(t, t1, inReal, cp, optInMAType as MAType, run, core);
      outReal.set(run.subarray(0, t1 - t + 1), t - lookbackTotal);
    }
    sp.optInMinPeriod = optInMinPeriod;
    sp.optInMaxPeriod = optInMaxPeriod;
    sp.optInMAType = optInMAType;
    sp.bank = [];
    mavpTapeOpen(sp, inReal, historyLen, lookbackTotal);
    outBegIdx.value = lookbackTotal;
    outNBElement.value = historyLen - lookbackTotal;
    sp.cur_outReal = outReal[outNBElement.value - 1];
    return RetCode.SUCCESS;
  }
  const seedPrefix = inReal.slice(0, lookbackTotal + 1);
  const bank: MaStream[] = [];
  let reach = 0;
  for (let bankIdx = 0; bankIdx < nBank; bankIdx++) {
    const slotSub = maOpenInternal(core, seedPrefix, lookbackTotal, optInMinPeriod + bankIdx, optInMAType as MAType);
    bank.push(slotSub);
    const slotReach = maTapeDetach(slotSub);
    if (slotReach > reach) {
      reach = slotReach;
    }
  }
  let cp = optInMinPeriod;
  if (inPeriods[lookbackTotal] > optInMaxPeriod) {
    cp = optInMaxPeriod;
  } else if (inPeriods[lookbackTotal] >= optInMinPeriod) {
    cp = inPeriods[lookbackTotal] | 0;
  }
  sp.optInMinPeriod = optInMinPeriod;
  sp.optInMaxPeriod = optInMaxPeriod;
  sp.optInMAType = optInMAType;
  sp.bank = bank;
  mavpTapeOpen(sp, seedPrefix, lookbackTotal + 1, reach);
  outReal[0] = bank[cp - optInMinPeriod].cur_outReal;
  for (let t = lookbackTotal + 1; t < historyLen; t++) {
    mavpStepImpl(sp, inReal[t], inPeriods[t]);
    outReal[t - lookbackTotal] = sp.cur_outReal;
  }
  outBegIdx.value = lookbackTotal;
  outNBElement.value = historyLen - lookbackTotal;
  sp.cur_outReal = outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function mavpOpenInternal(
  core: Core,
  inReal: Float64Array,
  inPeriods: Float64Array,
  startIdx: number,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: number,
): MavpStream {
  const sp = MavpStream.of(core);
  const retCode = mavpOpenImpl(sp, inReal, inPeriods, startIdx, optInMinPeriod, optInMaxPeriod, optInMAType);
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAVP open', inReal.length, startIdx, mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MAVP open', PARAM_RANGES, optInMinPeriod, optInMaxPeriod, optInMAType);
  }
  throw streamFailure('MAVP open', retCode);
}

/** @internal */
export function mavpOpenPositional(
  inReal: ArrayLike<number>,
  inPeriods: ArrayLike<number>,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): MavpStream {
  optInMinPeriod = requireInt32('MAVP open', 'minPeriod', optInMinPeriod);
  optInMaxPeriod = requireInt32('MAVP open', 'maxPeriod', optInMaxPeriod);
  optInMAType = requireInt32('MAVP open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('MAVP open', 'real', inReal);
  requireHistory('MAVP open', 'real', inReal.length);
  requireArgument('MAVP open', 'periods', inPeriods);
  if (mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MAVP open', PARAM_RANGES, optInMinPeriod, optInMaxPeriod, optInMAType);
  }
  requireHistoryLength('MAVP open', 'periods', inPeriods.length, inReal.length);
  return mavpOpenInternal(core, float64(inReal), float64(inPeriods), 0, optInMinPeriod, optInMaxPeriod, optInMAType);
}

/** @internal */
export function mavpOpenAndFillPositional(
  inReal: ArrayLike<number>,
  inPeriods: ArrayLike<number>,
  optInMinPeriod: number,
  optInMaxPeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MavpStream {
  optInMinPeriod = requireInt32('MAVP openAndFill', 'minPeriod', optInMinPeriod);
  optInMaxPeriod = requireInt32('MAVP openAndFill', 'maxPeriod', optInMaxPeriod);
  optInMAType = requireInt32('MAVP openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('MAVP openAndFill', 'real', inReal);
  requireHistory('MAVP openAndFill', 'real', inReal.length);
  requireArgument('MAVP openAndFill', 'periods', inPeriods);
  const guardLookback = mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAVP openAndFill', PARAM_RANGES, optInMinPeriod, optInMaxPeriod, optInMAType);
  }
  const guardOutLen = openFillCount('MAVP openAndFill', inReal.length, guardLookback);
  requireHistoryLength('MAVP openAndFill', 'periods', inPeriods.length, inReal.length);
  requireOutput('MAVP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  const inPeriodsF64 = float64(inPeriods);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAVP openAndFill', 'outReal', 'real');
  }
  if (outReal.buffer === inPeriodsF64.buffer && outReal.byteOffset === inPeriodsF64.byteOffset) {
    throw sharedMemory('MAVP openAndFill', 'outReal', 'periods');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('MAVP openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inPeriodsF64)) {
    throw sharedMemory('MAVP openAndFill', 'outReal', 'periods');
  }
  const sp = MavpStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = mavpOpenAndFillImpl(sp, inRealF64, inPeriodsF64, optInMinPeriod, optInMaxPeriod, optInMAType, outBegIdx, outNBElement, outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAVP openAndFill', inReal.length, 0, mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MAVP openAndFill', PARAM_RANGES, optInMinPeriod, optInMaxPeriod, optInMAType);
  }
  throw streamFailure('MAVP openAndFill', retCode);
}

/**
 * Opens a live MAVP stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link mavp} there.
 *
 * @param real - Warm-up history. series to be averaged.
 * @param periods - Warm-up history. per-bar desired MA period.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MavpOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `mavpLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { MAType, mavpOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const periods = Float64Array.from({ length: 252 }, (_, i) => 5 + i % 10);
 * const stream = mavpOpen(series, periods, {
 *   minPeriod: 2,
 *   maxPeriod: 30,
 *   maType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9, 14); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 14); // the bar closes
 * ```
 */
export function mavpOpen(real: ArrayLike<number>, periods: ArrayLike<number>, options?: MavpOptions): MavpStream {
  const o = mavpOptionsOf('MAVP open', options);
  const optInMinPeriod = orDefault(o.minPeriod, Core.INTEGER_DEFAULT);
  const optInMaxPeriod = orDefault(o.maxPeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MAVP open', o.core);
  return mavpOpenPositional(real, periods, optInMinPeriod, optInMaxPeriod, optInMAType, core);
}

/**
 * {@link mavpOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link mavp}.
 *
 * @param real - Warm-up history. series to be averaged.
 * @param periods - Warm-up history. per-bar desired MA period.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MavpOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link mavp} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `mavpLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, mavpOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const periods = Float64Array.from({ length: 252 }, (_, i) => 5 + i % 10);
 * const { stream, begIdx, values } = mavpOpenAndFill(series, periods, {
 *   minPeriod: 2,
 *   maxPeriod: 30,
 *   maType: MAType.SMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function mavpOpenAndFill(real: ArrayLike<number>, periods: ArrayLike<number>, options?: MavpOptions): MavpResult & { stream: MavpStream } {
  const o = mavpOptionsOf('MAVP openAndFill', options);
  const optInMinPeriod = orDefault(o.minPeriod, Core.INTEGER_DEFAULT);
  const optInMaxPeriod = orDefault(o.maxPeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MAVP openAndFill', o.core);
  const capacity = fillCapacity(mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType, core), real, periods);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = mavpOpenAndFillPositional(real, periods, optInMinPeriod, optInMaxPeriod, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
