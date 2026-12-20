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
 *  092526 MF,CC  Initial version (#450).
 *  092626 MF,CC  O(1) per bar over exact sums (#453).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, cgLookbackPositional, cgOptionsOf } from '../shared/cg.ts';
import type { CgOptions, CgResult, cgLookback } from '../shared/cg.ts';

/** @internal */
export function cgImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let trailingIdx = 0;
  let j = 0;
  let k = 0;
  let limbs = 0;
  let fits = 0;
  let maxAt = 0;
  let failAt = 0;
  let stickyBars = 0;
  let fit2Mid = 0;
  let fit2Lo = 0;
  let fit3Mid = 0;
  let num = 0;
  let den = 0;
  let value = 0;
  let periodDouble = 0;
  let flatValue = 0;
  let weightTotal = 0;
  let width2 = 0;
  let width3 = 0;
  let ylim2 = 0;
  let ylim3 = 0;
  let head2 = 0;
  let head3 = 0;
  let scale = 0;
  let width = 0;
  let invWidth = 0;
  let widthSq = 0;
  let invWidthSq = 0;
  let ylim = 0;
  let maxAbs = 0;
  let half = 0;
  let scale2Mid = 0;
  let scale2Lo = 0;
  let scale3Mid = 0;
  let scale3Lo = 0;
  let x = 0;
  let y = 0;
  let a = 0;
  let b = 0;
  let c = 0;
  let q = 0;
  let t = 0;
  let denA = 0;
  let denB = 0;
  let denC = 0;
  let numA = 0;
  let numB = 0;
  let numC = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = cgLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  periodDouble = optInTimePeriod;
  flatValue = -(periodDouble + 1.0) * 0.5;
  /* Each window value is held as y = x*scale, an integer, split into 2 or 3
   * integer-valued limbs of `width`. The bounds keep every limb of both the
   * weighted and the plain sum below 2^53 while the total weight is at most
   * 2^tb, so every add and subtract below is exact, and every product is by a
   * power of two or of two integers whose result is below 2^53. That makes
   * each output depend on its window alone, whatever scale or limb count the
   * call reached it with. Keep it that way: a rounded operation anywhere in
   * the limb arithmetic makes the output depend on the start index.
   *
   * 2 limbs: width 2^(53-tb), |y| < 2^(104-2tb).
   * 3 limbs: width min(2^(53-tb), 2^26), |y| < 2^(51-tb) * width^2.
   *
   * Keep every product out of an addition in the same expression: each
   * product is exact, so fusing would change no value, only cost a call
   * where FMA is not inlined.
   */
  weightTotal = 1.0;
  while (weightTotal < periodDouble * (periodDouble + 1.0) * 0.5) {
    weightTotal *= 2.0;
  }
  width2 = 9007199254740992.0 / weightTotal;
  ylim2 = 0.25 * width2 * width2;
  width3 = width2;
  if (width3 > 67108864.0) {
    width3 = 67108864.0;
  }
  ylim3 = 0.25 * width2 * width3 * width3;
  /* A scale below the largest that fits leaves room for the window's
   * magnitude to grow before a rebuild, split evenly with the room left for
   * finer values.
   */
  head2 = 1.0;
  while (head2 * head2 * 9007199254740992.0 < ylim2) {
    head2 *= 2.0;
  }
  head3 = 1.0;
  while (head3 * head3 * 9007199254740992.0 < ylim3) {
    head3 *= 2.0;
  }
  limbs = 0;
  stickyBars = 0;
  scale = 1.0;
  width = 1.0;
  invWidth = 1.0;
  widthSq = 1.0;
  invWidthSq = 1.0;
  ylim = 0.0;
  half = 1.0;
  denA = 0.0;
  denB = 0.0;
  denC = 0.0;
  numA = 0.0;
  numB = 0.0;
  numC = 0.0;
  num = 0.0;
  den = 0.0;
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - lookbackTotal;
  while (today <= endIdx) {
    /* Between bars the sums hold the window less its oldest value. */
    fits = 0;
    x = inReal[today];
    y = x * scale;
    if (limbs === 2) {
      if (Math.abs(y) < ylim && (y !== 0.0 || x === 0.0)) {
        t = y * invWidth;
        a = t + 6755399441055744.0 - 6755399441055744.0;
        t = a * width;
        c = y - t;
        if (c + 6755399441055744.0 - 6755399441055744.0 === c) {
          denA += a;
          denC += c;
          numA += denA;
          numC += denC;
          fits = 1;
        }
      }
    } else if (limbs === 3) {
      if (Math.abs(y) < ylim && (y !== 0.0 || x === 0.0)) {
        t = y * invWidthSq;
        a = t + 6755399441055744.0 - 6755399441055744.0;
        t = a * widthSq;
        q = y - t;
        t = q * invWidth;
        b = t + 6755399441055744.0 - 6755399441055744.0;
        t = b * width;
        c = q - t;
        if (c + 6755399441055744.0 - 6755399441055744.0 === c) {
          denA += a;
          denB += b;
          denC += c;
          numA += denA;
          numB += denB;
          numC += denC;
          fits = 1;
        }
      }
    }
    if (fits === 0 && limbs === 0 && stickyBars > 0) {
      /* Both witnesses of the last failed fit are still in the window, so
       * it cannot fit either: its largest value can only be larger, which
       * only coarsens the scale the failing value already missed.
       */
      stickyBars -= 1;
      num = 0.0;
      den = 0.0;
      for (j = today - lookbackTotal; j <= today; j += 1) {
        den += inReal[j];
        num += den;
      }
    } else if (fits === 0) {
      /* The incoming value does not fit the scale: pick one from the
       * window alone.
       */
      maxAbs = 0.0;
      maxAt = 0;
      k = 0;
      for (j = today - lookbackTotal; j <= today; j += 1) {
        x = Math.abs(inReal[j]);
        if (x >= maxAbs) {
          maxAbs = x;
          maxAt = k;
        }
        k += 1;
      }
      /* The largest power of two not above the window's largest
       * magnitude. The search may start from any finite power of two, so
       * it starts from the last window's; keep it uncapped, or a start far
       * from the answer stops short and the fit then depends on the
       * previous window. A window with an infinite magnitude fails the fit
       * at any scale, so it keeps the last one.
       */
      if (maxAbs > 0.0 && maxAbs <= 1.7976931348623157e308) {
        while (half * 65536.0 <= maxAbs) {
          half *= 65536.0;
        }
        while (half * 2.0 <= maxAbs) {
          half *= 2.0;
        }
        while (half > maxAbs * 65536.0) {
          half *= 1.52587890625e-5;
        }
        while (half > maxAbs) {
          half *= 0.5;
        }
      }
      /* The largest scale each limb count allows, and the same with
       * headroom, at most 2^1022 so that the scale itself is finite. The
       * largest 3-limb scale is the most permissive there is: the window
       * fits some scale only if every value is an integer at that one. A
       * scale below 1 can round a small value to 0, which is not a fit.
       */
      scale2Lo = ylim2 * 0.5 / half;
      if (scale2Lo > 4.49423283715579e307) {
        scale2Lo = 4.49423283715579e307;
      }
      scale2Mid = scale2Lo / head2;
      scale3Lo = ylim3 * 0.5 / half;
      if (scale3Lo > 4.49423283715579e307) {
        scale3Lo = 4.49423283715579e307;
      }
      scale3Mid = scale3Lo / head3;
      /* The same pass sums the window as it stands, oldest first, for when
       * nothing fits: non-finite values, bits below 2^-1022, or too wide a
       * span of magnitudes.
       */
      fit2Mid = 1;
      fit2Lo = 1;
      fit3Mid = 1;
      failAt = -1;
      num = 0.0;
      den = 0.0;
      k = 0;
      for (j = today - lookbackTotal; j <= today; j += 1) {
        x = inReal[j];
        den += x;
        num += den;
        y = Math.abs(x * scale2Mid);
        if (!(y < ylim2) || y < 4503599627370496.0 && y + 4503599627370496.0 - 4503599627370496.0 !== y || y === 0.0 && x !== 0.0) {
          fit2Mid = 0;
        }
        y = Math.abs(x * scale2Lo);
        if (!(y < ylim2) || y < 4503599627370496.0 && y + 4503599627370496.0 - 4503599627370496.0 !== y || y === 0.0 && x !== 0.0) {
          fit2Lo = 0;
        }
        y = Math.abs(x * scale3Mid);
        if (!(y < ylim3) || y < 4503599627370496.0 && y + 4503599627370496.0 - 4503599627370496.0 !== y || y === 0.0 && x !== 0.0) {
          fit3Mid = 0;
        }
        y = Math.abs(x * scale3Lo);
        if (!(y < ylim3) || y < 4503599627370496.0 && y + 4503599627370496.0 - 4503599627370496.0 !== y || y === 0.0 && x !== 0.0) {
          failAt = k;
        }
        k += 1;
      }
      limbs = 0;
      if (failAt >= 0) {
        if (failAt < maxAt) {
          stickyBars = failAt;
        } else {
          stickyBars = maxAt;
        }
      } else {
        if (fit2Mid === 1 || fit2Lo === 1) {
          limbs = 2;
          width = width2;
          ylim = ylim2;
          if (fit2Mid === 1) {
            scale = scale2Mid;
          } else {
            scale = scale2Lo;
          }
        } else {
          limbs = 3;
          width = width3;
          ylim = ylim3;
          if (fit3Mid === 1) {
            scale = scale3Mid;
          } else {
            scale = scale3Lo;
          }
        }
        invWidth = 1.0 / width;
        widthSq = width * width;
        invWidthSq = invWidth * invWidth;
        denA = 0.0;
        denB = 0.0;
        denC = 0.0;
        numA = 0.0;
        numB = 0.0;
        numC = 0.0;
        if (limbs === 2) {
          for (j = today - lookbackTotal; j <= today; j += 1) {
            y = inReal[j] * scale;
            t = y * invWidth;
            a = t + 6755399441055744.0 - 6755399441055744.0;
            t = a * width;
            c = y - t;
            denA += a;
            denC += c;
            numA += denA;
            numC += denC;
          }
        } else {
          for (j = today - lookbackTotal; j <= today; j += 1) {
            y = inReal[j] * scale;
            t = y * invWidthSq;
            a = t + 6755399441055744.0 - 6755399441055744.0;
            t = a * widthSq;
            q = y - t;
            t = q * invWidth;
            b = t + 6755399441055744.0 - 6755399441055744.0;
            t = b * width;
            c = q - t;
            denA += a;
            denB += b;
            denC += c;
            numA += denA;
            numB += denB;
            numC += denC;
          }
        }
      }
    }
    /* One rounding each: the limbs are carried into range first, so the
     * last add sees two exact values.
     */
    if (limbs === 2) {
      t = denA * width;
      den = t + denC;
      t = numA * width;
      num = t + numC;
    } else if (limbs === 3) {
      t = denC * invWidth;
      q = t + 6755399441055744.0 - 6755399441055744.0;
      b = denB + q;
      t = q * width;
      c = denC - t;
      t = b * invWidth;
      q = t + 6755399441055744.0 - 6755399441055744.0;
      t = q * width;
      b = b - t;
      t = b * width;
      c = t + c;
      t = denA + q;
      t = t * widthSq;
      den = t + c;
      t = numC * invWidth;
      q = t + 6755399441055744.0 - 6755399441055744.0;
      b = numB + q;
      t = q * width;
      c = numC - t;
      t = b * invWidth;
      q = t + 6755399441055744.0 - 6755399441055744.0;
      t = q * width;
      b = b - t;
      t = b * width;
      c = t + c;
      t = numA + q;
      t = t * widthSq;
      num = t + c;
    }
    /* The denominator is a signed sum, so only an exact zero is degenerate.
     * It is answered with the flat-window value, which keeps every output a
     * function of its own window; an epsilon band would carry the quote unit
     * (#253).
     */
    if (den !== 0.0) {
      value = -num / den;
    } else {
      value = flatValue;
    }
    if (limbs === 2) {
      y = inReal[trailingIdx] * scale;
      t = y * invWidth;
      a = t + 6755399441055744.0 - 6755399441055744.0;
      t = a * width;
      c = y - t;
      denA -= a;
      denC -= c;
      numA -= periodDouble * a;
      numC -= periodDouble * c;
    } else if (limbs === 3) {
      y = inReal[trailingIdx] * scale;
      t = y * invWidthSq;
      a = t + 6755399441055744.0 - 6755399441055744.0;
      t = a * widthSq;
      q = y - t;
      t = q * invWidth;
      b = t + 6755399441055744.0 - 6755399441055744.0;
      t = b * width;
      c = q - t;
      denA -= a;
      denB -= b;
      denC -= c;
      numA -= periodDouble * a;
      numB -= periodDouble * b;
      numC -= periodDouble * c;
    }
    /* After the trailing value is read: outReal may be inReal. */
    outReal[outIdx] = value;
    trailingIdx += 1;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cgPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CG', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CG', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CG', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CG', startIdx, endIdx);
  }
  const guardLookback = cgLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CG', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('CG', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CG', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('CG', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cgImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CG', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * CG tracks the balance point of recent values as a smooth oscillator with little
 * lag. John Ehlers' Center of Gravity oscillator weights each of the last
 * `timePeriod` values by its position counting back from the current bar, which is
 * position 1, divides by the sum of the values, then negates the result so that it
 * rises with price. Ehlers reads turning points from it and trades its crossings
 * with a copy of itself delayed by one bar. For a positive series it stays between
 * -timePeriod and -1, and a flat window sits at the midpoint, -(timePeriod+1)/2.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cg](https://ta-lib.org/functions/cg).
 *
 * **Notes**
 * - **The input is assumed positive.** The sum of the window is the divisor. Near
 *   zero the divisor is small and the output very large; no error is returned. A
 *   series that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here.
 * - Ehlers' default input is the median price (H+L)/2: pass the output of MEDPRICE
 *   to reproduce it.
 * - His 2004 book presents the same oscillator shifted up by (timePeriod+1)/2, so
 *   that a flat window reads 0: add (timePeriod+1)/2 to the output to obtain that
 *   form.
 * - Where the window sums to exactly zero the author's listing keeps its previous
 *   value; TA-Lib returns -(timePeriod+1)/2, so every value depends on its own
 *   window alone.
 * - Both sums are exact before the divide, so a window summing to exactly zero is
 *   always recognised and the value does not depend on where the call started. The
 *   exception is a window holding a non-finite value, a value with bits below
 *   2^-1022 (every subnormal, and only values under about 2e-292), or values that
 *   together span more binary digits than the sums can hold exactly (97 at the
 *   default period, 84 at 1000, 58 at 100000): it is summed in floating point,
 *   oldest value first.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cgLookback} is a success with empty outputs.
 *
 * @param real - The series to measure.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CgOptions}.
 * @returns `begIdx` and the values; see {@link CgResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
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
 * import { cg } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cg(series, { timePeriod: 10 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`cti`](https://ta-lib.org/functions/cti)
 */
export function cg(real: ArrayLike<number>, options?: CgOptions): CgResult {
  const o = cgOptionsOf('CG', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('CG', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CG', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CG', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CG', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CG', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CG', startIdx, endIdx);
  }
  const guardLookback = cgLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CG', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('CG', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CG', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('CG', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cgImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CG', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
