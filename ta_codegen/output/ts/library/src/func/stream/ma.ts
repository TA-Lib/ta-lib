// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { AlmaStream, almaOpenAndFillInternal, almaOpenAndFillPositional, almaOpenInternal, almaPeekTape, almaStepTape, almaTapeDetach } from '../stream/alma.ts';
import { DemaStream, demaOpenAndFillInternal, demaOpenAndFillPositional, demaOpenInternal, demaPeekTape, demaStepTape, demaTapeDetach } from '../stream/dema.ts';
import { EmaStream, emaOpenAndFillInternal, emaOpenAndFillPositional, emaOpenInternal, emaPeekTape, emaStepTape, emaTapeDetach } from '../stream/ema.ts';
import { HmaStream, hmaOpenAndFillInternal, hmaOpenAndFillPositional, hmaOpenInternal, hmaPeekTape, hmaStepTape, hmaTapeDetach } from '../stream/hma.ts';
import { KamaStream, kamaOpenAndFillInternal, kamaOpenAndFillPositional, kamaOpenInternal, kamaPeekTape, kamaStepTape, kamaTapeDetach } from '../stream/kama.ts';
import { MamaOut, MamaStream, mamaOpenAndFillInternal, mamaOpenAndFillPositional, mamaOpenInternal, mamaPeekTape, mamaStepTape, mamaTapeDetach } from '../stream/mama.ts';
import { RmaStream, rmaOpenAndFillInternal, rmaOpenAndFillPositional, rmaOpenInternal, rmaPeekTape, rmaStepTape, rmaTapeDetach } from '../stream/rma.ts';
import { SmaStream, smaOpenAndFillInternal, smaOpenAndFillPositional, smaOpenInternal, smaPeekTape, smaStepTape, smaTapeDetach, smaTapeEvent } from '../stream/sma.ts';
import { SsfStream, ssfOpenAndFillInternal, ssfOpenAndFillPositional, ssfOpenInternal, ssfPeekTape, ssfStepTape, ssfTapeDetach } from '../stream/ssf.ts';
import { T3Stream, t3OpenAndFillInternal, t3OpenAndFillPositional, t3OpenInternal, t3PeekTape, t3StepTape, t3TapeDetach } from '../stream/t3.ts';
import { TemaStream, temaOpenAndFillInternal, temaOpenAndFillPositional, temaOpenInternal, temaPeekTape, temaStepTape, temaTapeDetach } from '../stream/tema.ts';
import { TrimaStream, trimaOpenAndFillInternal, trimaOpenAndFillPositional, trimaOpenInternal, trimaPeekTape, trimaStepTape, trimaTapeDetach } from '../stream/trima.ts';
import { UsfStream, usfOpenAndFillInternal, usfOpenAndFillPositional, usfOpenInternal, usfPeekTape, usfStepTape, usfTapeDetach } from '../stream/usf.ts';
import { VidyaStream, vidyaOpenAndFillInternal, vidyaOpenAndFillPositional, vidyaOpenInternal, vidyaPeekTape, vidyaStepTape, vidyaTapeDetach } from '../stream/vidya.ts';
import { WmaStream, wmaOpenAndFillInternal, wmaOpenAndFillPositional, wmaOpenInternal, wmaPeekTape, wmaStepTape, wmaTapeDetach } from '../stream/wma.ts';
import { ZlemaStream, zlemaOpenAndFillInternal, zlemaOpenAndFillPositional, zlemaOpenInternal, zlemaPeekTape, zlemaStepTape, zlemaTapeDetach } from '../stream/zlema.ts';
import { PARAM_RANGES, maLookbackPositional, maOptionsOf } from '../shared/ma.ts';
import type { MaOptions, MaResult } from '../shared/ma.ts';
import type { ma } from '../batch/ma.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MA stream: one value per closed bar, bit-identical to {@link ma} over the
 * same series. Open it with {@link maOpen} or {@link maOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ma](https://ta-lib.org/functions/ma).
 */
export class MaStream {
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  sub: SmaStream | EmaStream | WmaStream | DemaStream | TemaStream | TrimaStream | KamaStream | MamaStream | T3Stream | HmaStream | ZlemaStream | RmaStream | VidyaStream | AlmaStream | SsfStream | UsfStream | null = null;
  /** @internal */
  arm: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MaStream {
    return new MaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Series to average.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +maUpdateEvent(this, real);
    }
    switch (this.arm) {
      case 0:
        this.cur_outReal = (this.sub as SmaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 2:
        this.cur_outReal = (this.sub as WmaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 4:
        this.cur_outReal = (this.sub as TemaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 5:
        this.cur_outReal = (this.sub as TrimaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 8:
        this.cur_outReal = (this.sub as T3Stream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 9:
        this.cur_outReal = (this.sub as HmaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 11:
        this.cur_outReal = (this.sub as RmaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      case 13:
        this.cur_outReal = (this.sub as AlmaStream).step(real);
        this.left = (left - 1) | 0;
        break;
      default:
        this.cur_outReal = real;
        maStepImpl(this);
    }
    return this.cur_outReal;
  }

  /** @internal */
  step(real: number): number {
    this.cur_outReal = real;
    maStepImpl(this);
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Series to average.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    const sub = sp.sub;
    switch (sp.arm) {
      case -1:
        return inReal;
      case 0: {
        return (sub as SmaStream).peek(inReal);
      }
      case 1: {
        return (sub as EmaStream).peek(inReal);
      }
      case 2: {
        return (sub as WmaStream).peek(inReal);
      }
      case 3: {
        return (sub as DemaStream).peek(inReal);
      }
      case 4: {
        return (sub as TemaStream).peek(inReal);
      }
      case 5: {
        return (sub as TrimaStream).peek(inReal);
      }
      case 6: {
        return (sub as KamaStream).peek(inReal);
      }
      case 7: {
        const subValue = (scratchMamaOut ??= new MamaOut());
        (sub as MamaStream).peek(inReal, subValue);
        return subValue.outMama;
      }
      case 8: {
        return (sub as T3Stream).peek(inReal);
      }
      case 9: {
        return (sub as HmaStream).peek(inReal);
      }
      case 10: {
        return (sub as ZlemaStream).peek(inReal);
      }
      case 11: {
        return (sub as RmaStream).peek(inReal);
      }
      case 12: {
        return (sub as VidyaStream).peek(inReal);
      }
      case 13: {
        return (sub as AlmaStream).peek(inReal);
      }
      case 14: {
        return (sub as SsfStream).peek(inReal);
      }
      case 15: {
        return (sub as UsfStream).peek(inReal);
      }
      default:
        throw failure('MA peek', RetCode.INTERNAL_ERROR);
    }
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MaStream {
    const c = new MaStream();
    c.cur_outReal = this.cur_outReal;
    c.sub = this.sub === null ? null : this.sub.clone();
    c.arm = this.arm;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function maUpdateEvent(sp: MaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MA update', 'real');
  }
  switch (sp.arm) {
    case 0:
      sp.cur_outReal = (sp.sub as SmaStream).step(real);
      sp.left--;
      break;
    case 2:
      sp.cur_outReal = (sp.sub as WmaStream).step(real);
      sp.left--;
      break;
    case 4:
      sp.cur_outReal = (sp.sub as TemaStream).step(real);
      sp.left--;
      break;
    case 5:
      sp.cur_outReal = (sp.sub as TrimaStream).step(real);
      sp.left--;
      break;
    case 8:
      sp.cur_outReal = (sp.sub as T3Stream).step(real);
      sp.left--;
      break;
    case 9:
      sp.cur_outReal = (sp.sub as HmaStream).step(real);
      sp.left--;
      break;
    case 11:
      sp.cur_outReal = (sp.sub as RmaStream).step(real);
      sp.left--;
      break;
    case 13:
      sp.cur_outReal = (sp.sub as AlmaStream).step(real);
      sp.left--;
      break;
    default:
      sp.cur_outReal = real;
      maStepImpl(sp);
  }
  return sp.cur_outReal;
}

function maStepImpl(sp: MaStream): void {
  const inReal = sp.cur_outReal;
  const sub = sp.sub;
  switch (sp.arm) {
    case -1:
      sp.left--;
      return;
    case 0: {
      sp.cur_outReal = (sub as SmaStream).step(inReal);
      sp.left--;
      return;
    }
    case 1: {
      sp.cur_outReal = (sub as EmaStream).step(inReal);
      sp.left--;
      return;
    }
    case 2: {
      sp.cur_outReal = (sub as WmaStream).step(inReal);
      sp.left--;
      return;
    }
    case 3: {
      sp.cur_outReal = (sub as DemaStream).step(inReal);
      sp.left--;
      return;
    }
    case 4: {
      sp.cur_outReal = (sub as TemaStream).step(inReal);
      sp.left--;
      return;
    }
    case 5: {
      sp.cur_outReal = (sub as TrimaStream).step(inReal);
      sp.left--;
      return;
    }
    case 6: {
      sp.cur_outReal = (sub as KamaStream).step(inReal);
      sp.left--;
      return;
    }
    case 7: {
      const subOut = (scratchMamaOut ??= new MamaOut());
      (sub as MamaStream).update(inReal, subOut);
      sp.cur_outReal = subOut.outMama;
      sp.left--;
      return;
    }
    case 8: {
      sp.cur_outReal = (sub as T3Stream).step(inReal);
      sp.left--;
      return;
    }
    case 9: {
      sp.cur_outReal = (sub as HmaStream).step(inReal);
      sp.left--;
      return;
    }
    case 10: {
      sp.cur_outReal = (sub as ZlemaStream).step(inReal);
      sp.left--;
      return;
    }
    case 11: {
      sp.cur_outReal = (sub as RmaStream).step(inReal);
      sp.left--;
      return;
    }
    case 12: {
      sp.cur_outReal = (sub as VidyaStream).step(inReal);
      sp.left--;
      return;
    }
    case 13: {
      sp.cur_outReal = (sub as AlmaStream).step(inReal);
      sp.left--;
      return;
    }
    case 14: {
      sp.cur_outReal = (sub as SsfStream).step(inReal);
      sp.left--;
      return;
    }
    case 15: {
      sp.cur_outReal = (sub as UsfStream).step(inReal);
      sp.left--;
      return;
    }
    default:
      sp.left--;
      return;
  }
}

/** @internal The stream whose `update` and `peek` answer for `handle`'s, typed as the handle. */
export function maStepTarget(handle: MaStream): MaStream {
  return handle.arm === -1 || handle.arm === 7 ? handle : handle.sub as unknown as MaStream;
}

function maOpenImpl(
  sp: MaStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
): RetCode {
  const historyLen = inReal.length;
  if (historyLen > Core.INDEX_MAX + 1) {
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
  if (historyLen < maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1 || optInMAType === MAType.DISABLED) {
    if (historyLen < maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.sub = null;
    sp.arm = -1;
    sp.cur_outReal = inReal[historyLen - 1];
    let fillLb = maLookbackPositional(optInTimePeriod, optInMAType as MAType, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.outRangeBegIdx = fillLb;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (historyLen - fillLb);
    return RetCode.SUCCESS;
  }
  switch (optInMAType) {
    case MAType.SMA: {
      const sub = smaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 0;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.EMA: {
      const sub = emaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 1;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.WMA: {
      const sub = wmaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 2;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.DEMA: {
      const sub = demaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 3;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.TEMA: {
      const sub = temaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 4;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.TRIMA: {
      const sub = trimaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 5;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.KAMA: {
      const sub = kamaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 6;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.MAMA: {
      const sub = mamaOpenInternal(core, inReal, startIdx, 0.5, 0.05);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 7;
      sp.cur_outReal = sub.cur_outMAMA;
      break;
    }
    case MAType.T3: {
      const sub = t3OpenInternal(core, inReal, startIdx, optInTimePeriod, 0.7);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 8;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.HMA: {
      const sub = hmaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 9;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.ZLEMA: {
      const sub = zlemaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 10;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.RMA: {
      const sub = rmaOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 11;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.VIDYA: {
      const sub = vidyaOpenInternal(core, inReal, startIdx, optInTimePeriod, (((((3 * optInTimePeriod) | 0) + 2) / 4) | 0));
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 12;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.ALMA: {
      const sub = almaOpenInternal(core, inReal, startIdx, optInTimePeriod, 6.0, 0.85);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 13;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.SSF: {
      const sub = ssfOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 14;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.USF: {
      const sub = usfOpenInternal(core, inReal, startIdx, optInTimePeriod);
      sp.outRangeBegIdx = sub.outRangeBegIdx;
      sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
      sp.left = sp.nextEvent - (sub.nextEvent - sub.left);
      sp.sub = sub;
      sp.arm = 15;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    default:
      return RetCode.BAD_PARAM;
  }
  return RetCode.SUCCESS;
}

function maOpenAndFillImpl(
  sp: MaStream,
  core: Core,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  const historyLen = inReal.length;
  if (historyLen > Core.INDEX_MAX + 1) {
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
  if ((outReal.buffer === inReal.buffer && outReal.byteOffset === inReal.byteOffset)) {
    return RetCode.BAD_PARAM;
  }
  if (historyLen > maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) && (overlaps(outReal, inReal))) {
    return RetCode.BAD_PARAM;
  }
  if (historyLen < maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1 || optInMAType === MAType.DISABLED) {
    if (historyLen < maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.sub = null;
    sp.arm = -1;
    let fillLb = maLookbackPositional(optInTimePeriod, optInMAType as MAType, core);
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
      outReal[fillIdx] = inReal[fillLb + fillIdx];
    }
    sp.cur_outReal = outReal[outNBElement.value - 1];
    return RetCode.SUCCESS;
  }
  switch (optInMAType) {
    case MAType.SMA: {
      const sub = smaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 0;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.EMA: {
      const sub = emaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 1;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.WMA: {
      const sub = wmaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 2;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.DEMA: {
      const sub = demaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 3;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.TEMA: {
      const sub = temaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 4;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.TRIMA: {
      const sub = trimaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 5;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.KAMA: {
      const sub = kamaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 6;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.MAMA: {
      const sub = mamaOpenAndFillPositional(inReal, 0.5, 0.05, outReal, new Float64Array(historyLen), core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 7;
      sp.cur_outReal = sub.cur_outMAMA;
      break;
    }
    case MAType.T3: {
      const sub = t3OpenAndFillPositional(inReal, optInTimePeriod, 0.7, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 8;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.HMA: {
      const sub = hmaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 9;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.ZLEMA: {
      const sub = zlemaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 10;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.RMA: {
      const sub = rmaOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 11;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.VIDYA: {
      const sub = vidyaOpenAndFillPositional(inReal, optInTimePeriod, (((((3 * optInTimePeriod) | 0) + 2) / 4) | 0), outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 12;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.ALMA: {
      const sub = almaOpenAndFillPositional(inReal, optInTimePeriod, 6.0, 0.85, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 13;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.SSF: {
      const sub = ssfOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 14;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.USF: {
      const sub = usfOpenAndFillPositional(inReal, optInTimePeriod, outReal, core);
      outBegIdx.value = sub.outRangeBegIdx;
      outNBElement.value = sub.nextEvent - sub.left;
      sp.sub = sub;
      sp.arm = 15;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    default:
      return RetCode.BAD_PARAM;
  }
  return RetCode.SUCCESS;
}

function maOpenAndFillInternalImpl(
  sp: MaStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  const historyLen = inReal.length;
  if (historyLen > Core.INDEX_MAX + 1) {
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
  if (historyLen < maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1 || optInMAType === MAType.DISABLED) {
    if (historyLen < maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.sub = null;
    sp.arm = -1;
    let fillLb = maLookbackPositional(optInTimePeriod, optInMAType as MAType, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
      outReal[fillIdx] = inReal[fillLb + fillIdx];
    }
    sp.cur_outReal = outReal[outNBElement.value - 1];
    return RetCode.SUCCESS;
  }
  switch (optInMAType) {
    case MAType.SMA: {
      const sub = smaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 0;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.EMA: {
      const sub = emaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 1;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.WMA: {
      const sub = wmaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 2;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.DEMA: {
      const sub = demaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 3;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.TEMA: {
      const sub = temaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 4;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.TRIMA: {
      const sub = trimaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 5;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.KAMA: {
      const sub = kamaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 6;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.MAMA: {
      const sub = mamaOpenAndFillInternal(core, inReal, startIdx, 0.5, 0.05, outBegIdx, outNBElement, outReal, new Float64Array(historyLen));
      sp.sub = sub;
      sp.arm = 7;
      sp.cur_outReal = sub.cur_outMAMA;
      break;
    }
    case MAType.T3: {
      const sub = t3OpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, 0.7, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 8;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.HMA: {
      const sub = hmaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 9;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.ZLEMA: {
      const sub = zlemaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 10;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.RMA: {
      const sub = rmaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 11;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.VIDYA: {
      const sub = vidyaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (((((3 * optInTimePeriod) | 0) + 2) / 4) | 0), outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 12;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.ALMA: {
      const sub = almaOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, 6.0, 0.85, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 13;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.SSF: {
      const sub = ssfOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 14;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    case MAType.USF: {
      const sub = usfOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
      sp.sub = sub;
      sp.arm = 15;
      sp.cur_outReal = sub.cur_outReal;
      break;
    }
    default:
      return RetCode.BAD_PARAM;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function maOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
): MaStream {
  const sp = MaStream.of();
  const retCode = maOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInMAType);
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MA open', inReal.length, startIdx, maLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MA open', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('MA open', retCode);
}

/** @internal */
export function maOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): MaStream {
  optInTimePeriod = requireInt32('MA open', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('MA open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('MA open', 'real', inReal);
  requireHistory('MA open', 'real', inReal.length);
  return maOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInMAType);
}

/** @internal */
export function maOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MaStream {
  optInTimePeriod = requireInt32('MA openAndFill', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('MA openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('MA openAndFill', 'real', inReal);
  requireHistory('MA openAndFill', 'real', inReal.length);
  const guardLookback = maLookbackPositional(optInTimePeriod, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MA openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardOutLen = openFillCount('MA openAndFill', inReal.length, guardLookback);
  requireOutput('MA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('MA openAndFill', 'outReal', 'real');
  }
  const sp = MaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maOpenAndFillImpl(sp, core, inRealF64, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MA openAndFill', inReal.length, 0, maLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MA openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('MA openAndFill', retCode);
}

/**
 * Opens a live MA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ma} there.
 *
 * @param real - Warm-up history. Series to average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { MAType, maOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = maOpen(series, { timePeriod: 30, maType: MAType.SMA });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function maOpen(real: ArrayLike<number>, options?: MaOptions): MaStream {
  const o = maOptionsOf('MA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MA open', o.core);
  return maOpenPositional(real, optInTimePeriod, optInMAType, core);
}

/**
 * {@link maOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link ma}.
 *
 * @param real - Warm-up history. Series to average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, maOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = maOpenAndFill(series, {
 *   timePeriod: 30,
 *   maType: MAType.SMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function maOpenAndFill(real: ArrayLike<number>, options?: MaOptions): MaResult & { stream: MaStream } {
  const o = maOptionsOf('MA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MA openAndFill', o.core);
  const capacity = fillCapacity(maLookbackPositional(optInTimePeriod, optInMAType, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = maOpenAndFillPositional(real, optInTimePeriod, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function maOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MaStream {
  const sp = MaStream.of();
  const retCode = maOpenAndFillInternalImpl(sp, core, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MA openAndFill', inReal.length, startIdx, maLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && maLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MA openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('MA openAndFill', retCode);
}

/** @internal */
export function maStepTape(sp: MaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  switch (sp.arm) {
    case -1:
      sp.cur_outReal = inReal;
      break;
    case 0: {
      sp.cur_outReal = smaStepTape(sp.sub as SmaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 1: {
      sp.cur_outReal = emaStepTape(sp.sub as EmaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 2: {
      sp.cur_outReal = wmaStepTape(sp.sub as WmaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 3: {
      sp.cur_outReal = demaStepTape(sp.sub as DemaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 4: {
      sp.cur_outReal = temaStepTape(sp.sub as TemaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 5: {
      sp.cur_outReal = trimaStepTape(sp.sub as TrimaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 6: {
      sp.cur_outReal = kamaStepTape(sp.sub as KamaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 7: {
      const sub = sp.sub as MamaStream;
      mamaStepTape(sub, tape, tapeBase, tapeMask, inReal);
      sp.cur_outReal = sub.cur_outMAMA;
      break;
    }
    case 8: {
      sp.cur_outReal = t3StepTape(sp.sub as T3Stream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 9: {
      sp.cur_outReal = hmaStepTape(sp.sub as HmaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 10: {
      sp.cur_outReal = zlemaStepTape(sp.sub as ZlemaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 11: {
      sp.cur_outReal = rmaStepTape(sp.sub as RmaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 12: {
      sp.cur_outReal = vidyaStepTape(sp.sub as VidyaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 13: {
      sp.cur_outReal = almaStepTape(sp.sub as AlmaStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 14: {
      sp.cur_outReal = ssfStepTape(sp.sub as SsfStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    case 15: {
      sp.cur_outReal = usfStepTape(sp.sub as UsfStream, tape, tapeBase, tapeMask, inReal);
      break;
    }
    default:
      break;
  }
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function maPeekTape(sp: MaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  switch (sp.arm) {
    case -1:
      return inReal;
    case 0: {
      return smaPeekTape(sp.sub as SmaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 1: {
      return emaPeekTape(sp.sub as EmaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 2: {
      return wmaPeekTape(sp.sub as WmaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 3: {
      return demaPeekTape(sp.sub as DemaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 4: {
      return temaPeekTape(sp.sub as TemaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 5: {
      return trimaPeekTape(sp.sub as TrimaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 6: {
      return kamaPeekTape(sp.sub as KamaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 7: {
      const subValue = (scratchMamaOut ??= new MamaOut());
      mamaPeekTape(sp.sub as MamaStream, tape, tapeBase, tapeMask, inReal, subValue);
      return subValue.outMama;
    }
    case 8: {
      return t3PeekTape(sp.sub as T3Stream, tape, tapeBase, tapeMask, inReal);
    }
    case 9: {
      return hmaPeekTape(sp.sub as HmaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 10: {
      return zlemaPeekTape(sp.sub as ZlemaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 11: {
      return rmaPeekTape(sp.sub as RmaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 12: {
      return vidyaPeekTape(sp.sub as VidyaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 13: {
      return almaPeekTape(sp.sub as AlmaStream, tape, tapeBase, tapeMask, inReal);
    }
    case 14: {
      return ssfPeekTape(sp.sub as SsfStream, tape, tapeBase, tapeMask, inReal);
    }
    case 15: {
      return usfPeekTape(sp.sub as UsfStream, tape, tapeBase, tapeMask, inReal);
    }
    default:
      throw failure('MA peek', RetCode.INTERNAL_ERROR);
  }
}

/** @internal */
export function maTapeEvent(sp: MaStream, tape: Float64Array, tapeBase: number, tapeMask: number): number {
  switch (sp.arm) {
    case 0:
      return smaTapeEvent(sp.sub as SmaStream, tape, tapeBase, tapeMask);
    default:
      return 2147483647;
  }
}

/** @internal */
export function maTapeDetach(sp: MaStream): number {
  switch (sp.arm) {
    case 0:
      return smaTapeDetach(sp.sub as SmaStream);
    case 1:
      return emaTapeDetach(sp.sub as EmaStream);
    case 2:
      return wmaTapeDetach(sp.sub as WmaStream);
    case 3:
      return demaTapeDetach(sp.sub as DemaStream);
    case 4:
      return temaTapeDetach(sp.sub as TemaStream);
    case 5:
      return trimaTapeDetach(sp.sub as TrimaStream);
    case 6:
      return kamaTapeDetach(sp.sub as KamaStream);
    case 7:
      return mamaTapeDetach(sp.sub as MamaStream);
    case 8:
      return t3TapeDetach(sp.sub as T3Stream);
    case 9:
      return hmaTapeDetach(sp.sub as HmaStream);
    case 10:
      return zlemaTapeDetach(sp.sub as ZlemaStream);
    case 11:
      return rmaTapeDetach(sp.sub as RmaStream);
    case 12:
      return vidyaTapeDetach(sp.sub as VidyaStream);
    case 13:
      return almaTapeDetach(sp.sub as AlmaStream);
    case 14:
      return ssfTapeDetach(sp.sub as SsfStream);
    case 15:
      return usfTapeDetach(sp.sub as UsfStream);
    default:
      return 0;
  }
}

let scratchMamaOut: MamaOut | null = null;
