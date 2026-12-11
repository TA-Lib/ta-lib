// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { MaStream, maOpenAndFillInternal } from '../stream/ma.ts';
import { StddevStream, stddevOpenAndFillInternal } from '../stream/stddev.ts';
import { PARAM_RANGES, bbandsLookbackPositional, bbandsOptionsOf } from '../shared/bbands.ts';
import type { BbandsOptions, BbandsResult } from '../shared/bbands.ts';
import type { bbands } from '../batch/bbands.ts';

/**** Streaming API *****/

/**
 * A live BBANDS stream: one value per closed bar, bit-identical to {@link bbands}
 * over the same series. Open it with {@link bbandsOpen} or
 * {@link bbandsOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bbands](https://ta-lib.org/functions/bbands).
 */
export class BbandsStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInNbDevUp: number = 0;
  /** @internal */
  optInNbDevDn: number = 0;
  /** @internal */
  optInMAType: number = 0;
  /** @internal */
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  /** @internal */
  sub0!: MaStream;
  /** @internal */
  sub1!: StddevStream;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): BbandsStream {
    return new BbandsStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link bbands} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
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
      throw streamFailure('BBANDS advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Input data series.
   * @param out - Receives the outputs and is returned; a new {@link BbandsOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: BbandsOut): BbandsOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('BBANDS update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('BBANDS update', 'BbandsOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('BBANDS update', 'real');
    }
    bbandsStepImpl(this, real);
    this.outRangeCount++;
    if (out === undefined) {
      out = new BbandsOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input data series.
   * @param out - Receives the outputs and is returned; a new {@link BbandsOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: BbandsOut): BbandsOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('BBANDS peek', 'BbandsOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('BBANDS peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tempReal = 0;
    let tempReal2 = 0;
    let cur_tempBuffer1 = 0;
    let cur_outRealUpperBand = 0;
    let cur_outRealLowerBand = 0;
    let cur_outRealMiddleBand = 0;
    cur_tempBuffer1 = sp.sub0.peek(inReal);
    cur_outRealUpperBand = sp.sub1.peek(inReal);
    if (sp.optInNbDevUp === sp.optInNbDevDn) {
      tempReal = cur_outRealUpperBand * sp.optInNbDevUp;
      tempReal2 = cur_tempBuffer1;
      cur_outRealUpperBand = tempReal2 + tempReal;
      cur_outRealLowerBand = tempReal2 - tempReal;
    } else {
      tempReal = cur_outRealUpperBand;
      tempReal2 = cur_tempBuffer1;
      cur_outRealUpperBand = fma(tempReal, sp.optInNbDevUp, tempReal2);
      cur_outRealLowerBand = tempReal2 - tempReal * sp.optInNbDevDn;
    }
    cur_outRealMiddleBand = cur_tempBuffer1;
    if (out === undefined) {
      out = new BbandsOut();
    }
    out.outUpperBand = cur_outRealUpperBand;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = cur_outRealLowerBand;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link BbandsOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: BbandsOut): BbandsOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('BBANDS value', 'BbandsOut');
    }
    if (out === undefined) {
      out = new BbandsOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): BbandsStream {
    const c = new BbandsStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInNbDevUp = this.optInNbDevUp;
    c.optInNbDevDn = this.optInNbDevDn;
    c.optInMAType = this.optInMAType;
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one BBANDS bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class BbandsOut {
  /** Middle band plus nbDevUp standard deviations. */
  outUpperBand: number = NaN;
  /** The moving average. */
  outMiddleBand: number = NaN;
  /** Middle band minus nbDevDn standard deviations. */
  outLowerBand: number = NaN;
}

function bbandsStepImpl(sp: BbandsStream, inReal: number): void {
  let tempReal = 0;
  let tempReal2 = 0;
  let cur_tempBuffer1 = 0;
  let cur_outRealUpperBand = 0;
  let cur_outRealLowerBand = 0;
  cur_tempBuffer1 = sp.sub0.update(inReal);
  cur_outRealUpperBand = sp.sub1.update(inReal);
  if (sp.optInNbDevUp === sp.optInNbDevDn) {
    tempReal = cur_outRealUpperBand * sp.optInNbDevUp;
    tempReal2 = cur_tempBuffer1;
    cur_outRealUpperBand = tempReal2 + tempReal;
    cur_outRealLowerBand = tempReal2 - tempReal;
  } else {
    tempReal = cur_outRealUpperBand;
    tempReal2 = cur_tempBuffer1;
    cur_outRealUpperBand = fma(tempReal, sp.optInNbDevUp, tempReal2);
    cur_outRealLowerBand = tempReal2 - tempReal * sp.optInNbDevDn;
  }
  sp.cur_outRealUpperBand = cur_outRealUpperBand;
  sp.cur_outRealMiddleBand = cur_tempBuffer1;
  sp.cur_outRealLowerBand = cur_outRealLowerBand;
}

function bbandsOpenImpl(
  sp: BbandsStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let i = 0;
  let maBegIdx = 0;
  let shiftIdx = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let tempBuffer1!: Float64Array;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevUp === Core.REAL_DEFAULT) {
    optInNbDevUp = 2.0;
  } else if (!(optInNbDevUp >= Core.REAL_MIN && optInNbDevUp <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevDn === Core.REAL_DEFAULT) {
    optInNbDevDn = 2.0;
  } else if (!(optInNbDevDn >= Core.REAL_MIN && optInNbDevDn <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outRealUpperBand = outStride === 1 ? outRealUpperBand : new Float64Array(historyLen);
  const sc_outRealMiddleBand = outStride === 1 ? outRealMiddleBand : new Float64Array(historyLen);
  const sc_outRealLowerBand = outStride === 1 ? outRealLowerBand : new Float64Array(historyLen);
  let lagNb0 = 0;
  /* General path (every MA type other than SMA): the middle band is the moving
   * average and the deviation is the standard deviation of the input, combined
   * at the same bar.
   */
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Without this the moving average below runs first, and for the MA types whose
   * lookback is BELOW the deviation's - TA_MAType_DISABLED (MA lookback 0) and
   * TA_MAType_MAMA at optInTimePeriod >= 34 - it reads the whole range and
   * computes a middle band the empty standard deviation then discards.
   * Observably identical (the empty deviation already yields 0,0 here), but it
   * is the difference between "a range that ends before the lookback reads nothing"
   * being true of this function and being false: with a caller-supplied inReal
   * that stops short of endIdx, that discarded work is an out-of-bounds read.
   * The SMA fast path above needs no such guard - its own lookback IS the
   * deviation's, so its clamp already covers it. Pinned by the zero-length
   * no-I/O probe over every guarded core, at every MA type.
   */
  if (bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The moving average begins no earlier than the deviation, so both fit the
   * outputs and are computed straight into them. Both read the input before
   * anything writes the output that may be it: the lower band is written last,
   * and the upper band is the deviation's own in-place call.
   */
  /* The moving average begins earlier and has more values than the outputs
   * hold, so it alone gets a buffer. The middle band is written only after
   * the deviation has read the input it may be.
   */
  tempBuffer1 = new Float64Array(endIdx - startIdx + 1);
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), outBegIdx, outNBElement, tempBuffer1);
  if (outNBElement.value === 0) {
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lagNb0 = outNBElement.value;
  /* Remember where the moving average begins, to realign it below. */
  maBegIdx = outBegIdx.value;
  const sub1 = stddevOpenAndFillInternal(core, inReal, outBegIdx.value, optInTimePeriod, 1.0, outBegIdx, outNBElement, sc_outRealUpperBand);
  /* The standard deviation (lookback optInTimePeriod-1) clamps to a later
   * begIdx than the moving average did - as with TA_MAType_MAMA (constant
   * lookback 32) and optInTimePeriod >= 34 - so copy the moving average forward
   * from that shift, pairing each band value's moving average and standard
   * deviation at the same bar. The guarded subtraction keeps shiftIdx
   * non-negative even when the standard deviation produced no output (an empty
   * range leaves *outBegIdx at 0), which the unconditional copy below then
   * handles as a zero-length move.
   */
  if (outBegIdx.value > maBegIdx) {
    shiftIdx = outBegIdx.value - maBegIdx;
  } else {
    shiftIdx = 0;
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb0 - shiftIdx - outNBElement.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  sc_outRealMiddleBand.set(tempBuffer1.subarray(shiftIdx, shiftIdx + outNBElement.value), 0);
  /* The deviation is read before either band is written: it is the upper
   * band.
   */
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = sc_outRealUpperBand[i] * optInNbDevUp;
      tempReal2 = sc_outRealMiddleBand[i];
      sc_outRealUpperBand[i] = tempReal2 + tempReal;
      sc_outRealLowerBand[i] = tempReal2 - tempReal;
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = sc_outRealUpperBand[i];
      tempReal2 = sc_outRealMiddleBand[i];
      sc_outRealUpperBand[i] = fma(tempReal, optInNbDevUp, tempReal2);
      sc_outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInNbDevUp = optInNbDevUp;
  sp.optInNbDevDn = optInNbDevDn;
  sp.optInMAType = optInMAType;
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.cur_outRealUpperBand = sc_outRealUpperBand[outNBElement.value - 1];
  sp.cur_outRealMiddleBand = sc_outRealMiddleBand[outNBElement.value - 1];
  sp.cur_outRealLowerBand = sc_outRealLowerBand[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function bbandsOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): BbandsStream {
  const sp = BbandsStream.of(core);
  const retCode = bbandsOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BBANDS openAndFill', inReal.length, startIdx, bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('BBANDS openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('BBANDS openAndFill', retCode);
}

/** @internal */
export function bbandsOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
): BbandsStream {
  const sp = BbandsStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = bbandsOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BBANDS open', inReal.length, startIdx, bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('BBANDS open', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('BBANDS open', retCode);
}

/** @internal */
export function bbandsOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): BbandsStream {
  optInTimePeriod = requireInt32('BBANDS open', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('BBANDS open', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('BBANDS open', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('BBANDS open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('BBANDS open', 'real', inReal);
  requireHistory('BBANDS open', 'real', inReal.length);
  return bbandsOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
}

/** @internal */
export function bbandsOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): BbandsStream {
  optInTimePeriod = requireInt32('BBANDS openAndFill', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('BBANDS openAndFill', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('BBANDS openAndFill', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('BBANDS openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('BBANDS openAndFill', 'real', inReal);
  requireHistory('BBANDS openAndFill', 'real', inReal.length);
  const guardLookback = bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBANDS openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardOutLen = openFillCount('BBANDS openAndFill', inReal.length, guardLookback);
  requireOutput('BBANDS openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('BBANDS openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('BBANDS openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outRealUpperBand.buffer === inRealF64.buffer && outRealUpperBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'real');
  }
  if (outRealMiddleBand.buffer === inRealF64.buffer && outRealMiddleBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'real');
  }
  if (outRealLowerBand.buffer === inRealF64.buffer && outRealLowerBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outLowerBand', 'real');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inRealF64)) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inRealF64)) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inRealF64)) {
    throw sharedMemory('BBANDS openAndFill', 'outLowerBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return bbandsOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live BBANDS stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link bbands} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BbandsOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bbandsLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number or a parameter outside
 *   its range.
 *
 * @example
 * ```ts
 * import { MAType, bbandsOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = bbandsOpen(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function bbandsOpen(real: ArrayLike<number>, options?: BbandsOptions): BbandsStream {
  const o = bbandsOptionsOf('BBANDS open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBANDS open', o.core);
  return bbandsOpenPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
}

/**
 * {@link bbandsOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link bbands}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link BbandsOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link bbands} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bbandsLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or a buffer too short, of the wrong type or starting where another buffer
 *   or a `Float64Array` input starts, or, on a history long enough to open, one
 *   sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, bbandsOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = bbandsOpenAndFill(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function bbandsOpenAndFill(real: ArrayLike<number>, options?: BbandsOptions): BbandsResult & { stream: BbandsStream } {
  const o = bbandsOptionsOf('BBANDS openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBANDS openAndFill', o.core);
  const capacity = fillCapacity(bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core), real);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = bbandsOpenAndFillPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
