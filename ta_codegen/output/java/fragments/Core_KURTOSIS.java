/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  091526 KL     First version (proposal-drafts issue #72).
 *  092126 MF,CC  Rebuild against the peak moments (issue #433).
 */

   /**
    * Number of leading input bars {@link Core#kurtosis} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of trailing values in the window (default
    *        30; range 4..10000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int kurtosisLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 4 || optInTimePeriod > 10000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#kurtosis}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of trailing values in the window (default
    *        30; range 4..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int kurtosisDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( kurtosisLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode kurtosisImpl( int startIdx,
                         int endIdx,
                         double inReal[],
                         int optInTimePeriod,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outReal[] )
   {
      double tempReal;
      double shift;
      double total1;
      double total2;
      double total3;
      double total4;
      double dev;
      double dev2;
      double residue;
      double residueSq;
      double moment2;
      double moment4;
      double sampleVar;
      double varSquared;
      double dPeriod;
      double coefA;
      double coefB;
      double invPeriod;
      double kurt;
      double peak2;
      double peak4;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      int reseedPeriod;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 4 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* G2, the sample-adjusted Fisher excess kurtosis. The coefficients are
       * computed in double: at the top of the parameter range coefA's denominator
       * (n-1)(n-2)(n-3) is ~1e12, far past what an int holds.
       *
       * The (n-2)(n-3) denominators are why the range starts at 4 rather than 1.
       * The argument contract rejects anything below it, and the n-1 lookback
       * guarantees a full window at the first emitted bar, so the estimator is
       * never handed fewer than four points and needs no runtime branch for it.
       */
      dPeriod = (double)optInTimePeriod;
      coefA = dPeriod * (dPeriod + 1.0) / ((dPeriod - 1.0) * (dPeriod - 2.0) * (dPeriod - 3.0));
      coefB = 3.0 * (dPeriod - 1.0) * (dPeriod - 1.0) / ((dPeriod - 2.0) * (dPeriod - 3.0));
      invPeriod = 1.0 / dPeriod;
      /* Deviations are measured against a shift near the window, so the running
       * sums stay at deviation scale instead of at price scale, and the central
       * moments are recovered from them by the binomial expansion below. The
       * period bounds the rounding the slide accumulates and is the only way out
       * of a NaN or Inf input, on which every trigger comparison is false; a stale
       * shift is caught by the triggers in the loop, not by this.
       */
      reseedPeriod = 32 * optInTimePeriod;
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = inReal[trailingIdx];
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      total4 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         dev = inReal[j] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = reseedPeriod;
      peak2 = total2;
      peak4 = total4;
      do {
         dev = inReal[i] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
         if( total2 > peak2 ) {
            peak2 = total2;
         }
         if( total4 > peak4 ) {
            peak4 = total4;
         }
         residue = total1 * invPeriod;
         residueSq = residue * residue;
         moment2 = total2 - dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
         /* Rebuild once either central moment falls below 1% of the largest
          * shifted sum of its power held since the last rebuild. That catches a
          * shift several sigma stale, where the expansion above cancels as
          * (u/sigma)^4, and a series decaying back onto the shift or an outlier
          * leaving the window, which leave current sums made mostly of rounding
          * that scales with the peaks.
          */
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0 ) {
            barsSinceReseed = reseedPeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += inReal[j];
            }
            shift = tempReal * invPeriod;
            total1 = 0.0;
            total2 = 0.0;
            total3 = 0.0;
            total4 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               dev = inReal[j] - shift;
               dev2 = dev * dev;
               total1 += dev;
               total2 += dev2;
               total3 += dev2 * dev;
               total4 += dev2 * dev2;
            }
            residue = total1 * invPeriod;
            residueSq = residue * residue;
            moment2 = total2 - dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            /* The left-to-right sum misses the mean by many ulps at a long
             * period, and a window whose spread is under that miss would fire a
             * trigger again on every bar. The residue just measured is the
             * miss: adding it back lands within about an ulp of the mean, where
             * a flat window's deviations are exactly 0.
             */
            if( moment2 < 0.01 * total2 || moment4 < 0.01 * total4 ) {
               shift += residue;
               total1 = 0.0;
               total2 = 0.0;
               total3 = 0.0;
               total4 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  dev = inReal[j] - shift;
                  dev2 = dev * dev;
                  total1 += dev;
                  total2 += dev2;
                  total3 += dev2 * dev;
                  total4 += dev2 * dev2;
               }
               residue = total1 * invPeriod;
               residueSq = residue * residue;
               moment2 = total2 - dPeriod * residueSq;
               moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            }
            peak2 = total2;
            peak4 = total4;
         }
         /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
          * A flat window reaches here with every deviation exactly 0, so this is
          * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
          * epsilon would be a cliff at a price level, not a noise floor (#243).
          */
         sampleVar = moment2 / (dPeriod - 1.0);
         varSquared = sampleVar * sampleVar;
         kurt = coefA * (moment4 / varSquared) - coefB;
         /* inReal and outReal may be the same buffer: read the trailing value
          * before the output write.
          */
         dev = inReal[trailingIdx] - shift;
         dev2 = dev * dev;
         total1 -= dev;
         total2 -= dev2;
         total3 -= dev2 * dev;
         total4 -= dev2 * dev2;
         trailingIdx += 1;
         outReal[outIdx++] = kurt;
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode kurtosisImpl( int startIdx,
                         int endIdx,
                         float inReal[],
                         int optInTimePeriod,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outReal[] )
   {
      double tempReal;
      double shift;
      double total1;
      double total2;
      double total3;
      double total4;
      double dev;
      double dev2;
      double residue;
      double residueSq;
      double moment2;
      double moment4;
      double sampleVar;
      double varSquared;
      double dPeriod;
      double coefA;
      double coefB;
      double invPeriod;
      double kurt;
      double peak2;
      double peak4;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      int reseedPeriod;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 4 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      dPeriod = (double)optInTimePeriod;
      coefA = dPeriod * (dPeriod + 1.0) / ((dPeriod - 1.0) * (dPeriod - 2.0) * (dPeriod - 3.0));
      coefB = 3.0 * (dPeriod - 1.0) * (dPeriod - 1.0) / ((dPeriod - 2.0) * (dPeriod - 3.0));
      invPeriod = 1.0 / dPeriod;
      reseedPeriod = 32 * optInTimePeriod;
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = (double)inReal[trailingIdx];
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      total4 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         dev = (double)inReal[j] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = reseedPeriod;
      peak2 = total2;
      peak4 = total4;
      do {
         dev = (double)inReal[i] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
         if( total2 > peak2 ) {
            peak2 = total2;
         }
         if( total4 > peak4 ) {
            peak4 = total4;
         }
         residue = total1 * invPeriod;
         residueSq = residue * residue;
         moment2 = total2 - dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0 ) {
            barsSinceReseed = reseedPeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += (double)inReal[j];
            }
            shift = tempReal * invPeriod;
            total1 = 0.0;
            total2 = 0.0;
            total3 = 0.0;
            total4 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               dev = (double)inReal[j] - shift;
               dev2 = dev * dev;
               total1 += dev;
               total2 += dev2;
               total3 += dev2 * dev;
               total4 += dev2 * dev2;
            }
            residue = total1 * invPeriod;
            residueSq = residue * residue;
            moment2 = total2 - dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            if( moment2 < 0.01 * total2 || moment4 < 0.01 * total4 ) {
               shift += residue;
               total1 = 0.0;
               total2 = 0.0;
               total3 = 0.0;
               total4 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  dev = (double)inReal[j] - shift;
                  dev2 = dev * dev;
                  total1 += dev;
                  total2 += dev2;
                  total3 += dev2 * dev;
                  total4 += dev2 * dev2;
               }
               residue = total1 * invPeriod;
               residueSq = residue * residue;
               moment2 = total2 - dPeriod * residueSq;
               moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            }
            peak2 = total2;
            peak4 = total4;
         }
         sampleVar = moment2 / (dPeriod - 1.0);
         varSquared = sampleVar * sampleVar;
         kurt = coefA * (moment4 / varSquared) - coefB;
         dev = (double)inReal[trailingIdx] - shift;
         dev2 = dev * dev;
         total1 -= dev;
         total2 -= dev2;
         total3 -= dev2 * dev;
         total4 -= dev2 * dev2;
         trailingIdx += 1;
         outReal[outIdx++] = kurt;
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * An estimate, from the trailing window, of the excess kurtosis of the
    * distribution its values come from: the fourth standardised moment minus 3,
    * so a normal distribution reads 0. A tail-weight measure: above 0 the
    * distribution has heavier tails than a normal one with the same variance,
    * below 0 lighter ones. The companion to the shipped <a
    * href="https://ta-lib.org/functions/var">{@code VAR}</a> and <a
    * href="https://ta-lib.org/functions/stddev">{@code STDDEV}</a> in the same
    * group.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/kurtosis">ta-lib.org/functions/kurtosis</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>This is {@code G2}, the form Excel {@code KURT} and {@code scipy.stats.kurtosis(bias=False)} compute. The other form in circulation is the biased {@code g2 = m₄/m₂² − 3} over population moments, a different estimator rather than a rounding convention: {@code G2 = (n−1)((n+1)·g2 + 6) / ((n−2)(n−3))}.</li>
    * <li>A point mass has no defensible excess kurtosis, so the degenerate window is NaN rather than a number: {@code 0} would assert normality and {@code −1.2} uniformity. This is deliberately unlike {@code VAR}, which floors to zero — a variance of zero says something true about the window.</li>
    * <li>The result is at most {@code n}, the value of one reading apart from {@code n−1} equal ones, so a window dominated by one outlier is legitimately far above 0.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#kurtosisLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to measure.
    * @param optInTimePeriod Number of trailing values in the window (default
    *        30; range 4..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Excess kurtosis of the trailing window, or NaN where the
    *        window has no spread. Must hold at least
    *        {@code endIdx - max(startIdx, kurtosisLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#var
    * @see Core#stddev
    * @see Core#bbands
    */
   public OutRange kurtosis( int startIdx,
                             int endIdx,
                             double inReal[],
                             int optInTimePeriod,
                             double outReal[] )
   {
      requireIndexRange("KURTOSIS", startIdx, endIdx);
      int guardStart = clampedStart("KURTOSIS", startIdx, kurtosisLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("KURTOSIS", "inReal", inReal, guardInLen);
      requireLength("KURTOSIS", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = kurtosisImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("KURTOSIS", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * An estimate, from the trailing window, of the excess kurtosis of the
    * distribution its values come from: the fourth standardised moment minus 3,
    * so a normal distribution reads 0. A tail-weight measure: above 0 the
    * distribution has heavier tails than a normal one with the same variance,
    * below 0 lighter ones. The companion to the shipped <a
    * href="https://ta-lib.org/functions/var">{@code VAR}</a> and <a
    * href="https://ta-lib.org/functions/stddev">{@code STDDEV}</a> in the same
    * group.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/kurtosis">ta-lib.org/functions/kurtosis</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>This is {@code G2}, the form Excel {@code KURT} and {@code scipy.stats.kurtosis(bias=False)} compute. The other form in circulation is the biased {@code g2 = m₄/m₂² − 3} over population moments, a different estimator rather than a rounding convention: {@code G2 = (n−1)((n+1)·g2 + 6) / ((n−2)(n−3))}.</li>
    * <li>A point mass has no defensible excess kurtosis, so the degenerate window is NaN rather than a number: {@code 0} would assert normality and {@code −1.2} uniformity. This is deliberately unlike {@code VAR}, which floors to zero — a variance of zero says something true about the window.</li>
    * <li>The result is at most {@code n}, the value of one reading apart from {@code n−1} equal ones, so a window dominated by one outlier is legitimately far above 0.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#kurtosisLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to measure.
    * @param optInTimePeriod Number of trailing values in the window (default
    *        30; range 4..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Excess kurtosis of the trailing window, or NaN where the
    *        window has no spread. Must hold at least
    *        {@code endIdx - max(startIdx, kurtosisLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#var
    * @see Core#stddev
    * @see Core#bbands
    */
   public OutRange kurtosis( int startIdx,
                             int endIdx,
                             float inReal[],
                             int optInTimePeriod,
                             double outReal[] )
   {
      requireIndexRange("KURTOSIS", startIdx, endIdx);
      int guardStart = clampedStart("KURTOSIS", startIdx, kurtosisLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("KURTOSIS", "inReal", inReal, guardInLen);
      requireLength("KURTOSIS", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = kurtosisImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("KURTOSIS", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live KURTOSIS stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#kurtosis} over the same series.
    * Open with {@link Core#kurtosisOpen}; there is no close — the handle is
    * ordinary heap state, unreferenced handles are simply garbage-collected.
    * <p>Concurrency: a handle is single-writer — {@code update}, {@code peek},
    * {@code value} and {@code clone} must not race with an {@code update} on
    * the same handle. With no concurrent {@code update}, {@code peek}/
    * {@code value}/{@code clone} never write the stream and may be called
    * concurrently after safe publication. Independent streams (a
    * {@code clone()} result included) are fully independent.
    * <p>Not serializable by design: to checkpoint, retain the history and
    * re-open — the result is bit-identical by contract.
    */
   public static final class KurtosisStream {
      private Core core;
      private int optInTimePeriod;
      private double shift;
      private double total1;
      private double total2;
      private double total3;
      private double total4;
      private double dPeriod;
      private double coefA;
      private double coefB;
      private double invPeriod;
      private double peak2;
      private double peak4;
      private int trailingIdx;
      private int nbInitialElementNeeded;
      private int barsSinceReseed;
      private int reseedPeriod;
      private int j;
      private int i;
      private int xMask;
      private double[] x_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private KurtosisStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#kurtosis} reports over the same bars: the
       * opener sets it to {@code (lookback, historyLen - lookback)}, every
       * accepted {@code update} adds one to the count — a rejected one
       * changes nothing, and neither does {@code peek} — and
       * {@code clone()} carries it verbatim. A plain
       * {@code open} hands back only the last value, a subset of this range,
       * because the caller chose not to take the fill.
       * <p>The last bar it can reach is {@link Core#INDEX_MAX}; past that
       * {@code update} and {@code advance} throw
       * {@link IndexOutOfBoundsException}.
       */
      public OutRange outRange() { return new OutRange(outRangeBegIdx, outRangeCount); }

      /**
       * Count one bar this stream was not fed: {@link #outRange()} advances
       * by one and nothing else moves — {@link #value()} keeps answering the previous
       * output, which is this bar's output too.
       * <p>For a bar the caller leaves out: one an {@code update} rejected
       * and that will not be re-fed, or a session with no print. Without it
       * two handles on one feed drift a bar apart when only one of them skips.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, the last one the batch tier
       * can address and the last this handle will count. {@code update}
       * throws the same there.
       */
      public void advance() {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("KURTOSIS advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private KurtosisStream( KurtosisStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.shift = other.shift;
         this.total1 = other.total1;
         this.total2 = other.total2;
         this.total3 = other.total3;
         this.total4 = other.total4;
         this.dPeriod = other.dPeriod;
         this.coefA = other.coefA;
         this.coefB = other.coefB;
         this.invPeriod = other.invPeriod;
         this.peak2 = other.peak2;
         this.peak4 = other.peak4;
         this.trailingIdx = other.trailingIdx;
         this.nbInitialElementNeeded = other.nbInitialElementNeeded;
         this.barsSinceReseed = other.barsSinceReseed;
         this.reseedPeriod = other.reseedPeriod;
         this.j = other.j;
         this.i = other.i;
         this.xMask = other.xMask;
         this.x_inReal = other.x_inReal.clone();
         this.cur_outReal = other.cur_outReal;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, returning the new current value.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value()} still answers the previous value. Re-feed the bar when a
       * corrected value arrives, or call {@link #advance()} to count it and
       * carry on; two handles on one feed drift a bar apart if neither
       * happens.
       * This is the one place the streaming tier is stricter than
       * the batch API, which computes on whatever it is given: a handle
       * retains its state, so a single non-finite bar would poison every
       * later value it produces.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, which no re-feed clears: the
       * handle has run out of index domain and only a shorter history can
       * start a new one.
       */
      public double update( double inReal ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("KURTOSIS update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("KURTOSIS update", "inReal");
         core.kurtosisStepImpl(this, inReal);
         this.outRangeCount++;
         return this.cur_outReal;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inReal ) {
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("KURTOSIS peek", "inReal");
         KurtosisStream sp = this;
         double tempReal;
         double dev;
         double dev2;
         double residue;
         double residueSq;
         double moment2;
         double moment4;
         double sampleVar;
         double varSquared;
         double kurt;
         int windowStart;
         int barsSinceReseed = sp.barsSinceReseed;
         double cur_outReal;
         int j;
         double peak2 = sp.peak2;
         double peak4 = sp.peak4;
         double shift = sp.shift;
         double total1 = sp.total1;
         double total2 = sp.total2;
         double total3 = sp.total3;
         double total4 = sp.total4;
         int trailingIdx = sp.trailingIdx;
         int pkSlot0;
         double pkVal0;
         pkSlot0 = sp.i & sp.xMask;
         pkVal0 = inReal;
         dev = (((sp.i & sp.xMask) != pkSlot0) ? sp.x_inReal[sp.i & sp.xMask] : pkVal0) - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
         if( total2 > peak2 ) {
            peak2 = total2;
         }
         if( total4 > peak4 ) {
            peak4 = total4;
         }
         residue = total1 * sp.invPeriod;
         residueSq = residue * residue;
         moment2 = total2 - sp.dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * sp.dPeriod * residueSq * residueSq;
         /* Rebuild once either central moment falls below 1% of the largest
          * shifted sum of its power held since the last rebuild. That catches a
          * shift several sigma stale, where the expansion above cancels as
          * (u/sigma)^4, and a series decaying back onto the shift or an outlier
          * leaving the window, which leave current sums made mostly of rounding
          * that scales with the peaks.
          */
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0 ) {
            windowStart = sp.i - sp.nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= sp.i; j += 1 ) {
               tempReal += ((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
            }
            shift = tempReal * sp.invPeriod;
            total1 = 0.0;
            total2 = 0.0;
            total3 = 0.0;
            total4 = 0.0;
            for( j = windowStart; j <= sp.i; j += 1 ) {
               dev = (((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0) - shift;
               dev2 = dev * dev;
               total1 += dev;
               total2 += dev2;
               total3 += dev2 * dev;
               total4 += dev2 * dev2;
            }
            residue = total1 * sp.invPeriod;
            residueSq = residue * residue;
            moment2 = total2 - sp.dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * sp.dPeriod * residueSq * residueSq;
            /* The left-to-right sum misses the mean by many ulps at a long
             * period, and a window whose spread is under that miss would fire a
             * trigger again on every bar. The residue just measured is the
             * miss: adding it back lands within about an ulp of the mean, where
             * a flat window's deviations are exactly 0.
             */
            if( moment2 < 0.01 * total2 || moment4 < 0.01 * total4 ) {
               shift += residue;
               total1 = 0.0;
               total2 = 0.0;
               total3 = 0.0;
               total4 = 0.0;
               for( j = windowStart; j <= sp.i; j += 1 ) {
                  dev = (((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0) - shift;
                  dev2 = dev * dev;
                  total1 += dev;
                  total2 += dev2;
                  total3 += dev2 * dev;
                  total4 += dev2 * dev2;
               }
               residue = total1 * sp.invPeriod;
               residueSq = residue * residue;
               moment2 = total2 - sp.dPeriod * residueSq;
               moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * sp.dPeriod * residueSq * residueSq;
            }
         }
         /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
          * A flat window reaches here with every deviation exactly 0, so this is
          * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
          * epsilon would be a cliff at a price level, not a noise floor (#243).
          */
         sampleVar = moment2 / (sp.dPeriod - 1.0);
         varSquared = sampleVar * sampleVar;
         kurt = sp.coefA * (moment4 / varSquared) - sp.coefB;
         /* inReal and outReal may be the same buffer: read the trailing value
          * before the output write.
          */
         dev = (((trailingIdx & sp.xMask) != pkSlot0) ? sp.x_inReal[trailingIdx & sp.xMask] : pkVal0) - shift;
         dev2 = dev * dev;
         total1 -= dev;
         total2 -= dev2;
         total3 -= dev2 * dev;
         total4 -= dev2 * dev2;
         trailingIdx += 1;
         cur_outReal = kurt;
         return cur_outReal;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} returned.
       * A pure field read; {@code peek} does not change it.
       */
      public double value() {
         return this.cur_outReal;
      }

      /**
       * An independent fork of this stream: both evolve separately from here
       * on. Buffers are copied and sub-streams cloned recursively; the
       * {@link Core} reference is shared, since a {@code Core} is immutable
       * for a stream's lifetime.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public KurtosisStream clone() {
         return new KurtosisStream(this);
      }
   }
   private void kurtosisStepImpl( KurtosisStream sp, double inReal )
   {
      double tempReal;
      double dev;
      double dev2;
      double residue;
      double residueSq;
      double moment2;
      double moment4;
      double sampleVar;
      double varSquared;
      double kurt;
      int windowStart;
      sp.x_inReal[sp.i & sp.xMask] = inReal;
      dev = sp.x_inReal[sp.i & sp.xMask] - sp.shift;
      dev2 = dev * dev;
      sp.total1 += dev;
      sp.total2 += dev2;
      sp.total3 += dev2 * dev;
      sp.total4 += dev2 * dev2;
      if( sp.total2 > sp.peak2 ) {
         sp.peak2 = sp.total2;
      }
      if( sp.total4 > sp.peak4 ) {
         sp.peak4 = sp.total4;
      }
      residue = sp.total1 * sp.invPeriod;
      residueSq = residue * residue;
      moment2 = sp.total2 - sp.dPeriod * residueSq;
      moment4 = Math.fma(6.0 * residueSq, sp.total2, sp.total4 - 4.0 * residue * sp.total3) - 3.0 * sp.dPeriod * residueSq * residueSq;
      /* Rebuild once either central moment falls below 1% of the largest
       * shifted sum of its power held since the last rebuild. That catches a
       * shift several sigma stale, where the expansion above cancels as
       * (u/sigma)^4, and a series decaying back onto the shift or an outlier
       * leaving the window, which leave current sums made mostly of rounding
       * that scales with the peaks.
       */
      sp.barsSinceReseed -= 1;
      if( moment2 < 0.01 * sp.peak2 || moment4 < 0.01 * sp.peak4 || sp.barsSinceReseed <= 0 ) {
         sp.barsSinceReseed = sp.reseedPeriod;
         windowStart = sp.i - sp.nbInitialElementNeeded;
         tempReal = 0.0;
         for( sp.j = windowStart; sp.j <= sp.i; sp.j += 1 ) {
            tempReal += sp.x_inReal[sp.j & sp.xMask];
         }
         sp.shift = tempReal * sp.invPeriod;
         sp.total1 = 0.0;
         sp.total2 = 0.0;
         sp.total3 = 0.0;
         sp.total4 = 0.0;
         for( sp.j = windowStart; sp.j <= sp.i; sp.j += 1 ) {
            dev = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
            dev2 = dev * dev;
            sp.total1 += dev;
            sp.total2 += dev2;
            sp.total3 += dev2 * dev;
            sp.total4 += dev2 * dev2;
         }
         residue = sp.total1 * sp.invPeriod;
         residueSq = residue * residue;
         moment2 = sp.total2 - sp.dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, sp.total2, sp.total4 - 4.0 * residue * sp.total3) - 3.0 * sp.dPeriod * residueSq * residueSq;
         /* The left-to-right sum misses the mean by many ulps at a long
          * period, and a window whose spread is under that miss would fire a
          * trigger again on every bar. The residue just measured is the
          * miss: adding it back lands within about an ulp of the mean, where
          * a flat window's deviations are exactly 0.
          */
         if( moment2 < 0.01 * sp.total2 || moment4 < 0.01 * sp.total4 ) {
            sp.shift += residue;
            sp.total1 = 0.0;
            sp.total2 = 0.0;
            sp.total3 = 0.0;
            sp.total4 = 0.0;
            for( sp.j = windowStart; sp.j <= sp.i; sp.j += 1 ) {
               dev = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
               dev2 = dev * dev;
               sp.total1 += dev;
               sp.total2 += dev2;
               sp.total3 += dev2 * dev;
               sp.total4 += dev2 * dev2;
            }
            residue = sp.total1 * sp.invPeriod;
            residueSq = residue * residue;
            moment2 = sp.total2 - sp.dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, sp.total2, sp.total4 - 4.0 * residue * sp.total3) - 3.0 * sp.dPeriod * residueSq * residueSq;
         }
         sp.peak2 = sp.total2;
         sp.peak4 = sp.total4;
      }
      /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
       * A flat window reaches here with every deviation exactly 0, so this is
       * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
       * epsilon would be a cliff at a price level, not a noise floor (#243).
       */
      sampleVar = moment2 / (sp.dPeriod - 1.0);
      varSquared = sampleVar * sampleVar;
      kurt = sp.coefA * (moment4 / varSquared) - sp.coefB;
      /* inReal and outReal may be the same buffer: read the trailing value
       * before the output write.
       */
      dev = sp.x_inReal[sp.trailingIdx & sp.xMask] - sp.shift;
      dev2 = dev * dev;
      sp.total1 -= dev;
      sp.total2 -= dev2;
      sp.total3 -= dev2 * dev;
      sp.total4 -= dev2 * dev2;
      sp.trailingIdx += 1;
      sp.cur_outReal = kurt;
      sp.i += 1;
   }
   private RetCode kurtosisOpenImpl( KurtosisStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double tempReal = 0;
      double shift;
      double total1;
      double total2;
      double total3;
      double total4;
      double dev = 0;
      double dev2 = 0;
      double residue = 0;
      double residueSq = 0;
      double moment2 = 0;
      double moment4 = 0;
      double sampleVar = 0;
      double varSquared = 0;
      double dPeriod;
      double coefA;
      double coefB;
      double invPeriod;
      double kurt = 0;
      double peak2;
      double peak4;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart = 0;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      int reseedPeriod;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 4 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* G2, the sample-adjusted Fisher excess kurtosis. The coefficients are
       * computed in double: at the top of the parameter range coefA's denominator
       * (n-1)(n-2)(n-3) is ~1e12, far past what an int holds.
       *
       * The (n-2)(n-3) denominators are why the range starts at 4 rather than 1.
       * The argument contract rejects anything below it, and the n-1 lookback
       * guarantees a full window at the first emitted bar, so the estimator is
       * never handed fewer than four points and needs no runtime branch for it.
       */
      dPeriod = (double)optInTimePeriod;
      coefA = dPeriod * (dPeriod + 1.0) / ((dPeriod - 1.0) * (dPeriod - 2.0) * (dPeriod - 3.0));
      coefB = 3.0 * (dPeriod - 1.0) * (dPeriod - 1.0) / ((dPeriod - 2.0) * (dPeriod - 3.0));
      invPeriod = 1.0 / dPeriod;
      /* Deviations are measured against a shift near the window, so the running
       * sums stay at deviation scale instead of at price scale, and the central
       * moments are recovered from them by the binomial expansion below. The
       * period bounds the rounding the slide accumulates and is the only way out
       * of a NaN or Inf input, on which every trigger comparison is false; a stale
       * shift is caught by the triggers in the loop, not by this.
       */
      reseedPeriod = 32 * optInTimePeriod;
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = inReal[trailingIdx];
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      total4 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         dev = inReal[j] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = reseedPeriod;
      peak2 = total2;
      peak4 = total4;
      do {
         dev = inReal[i] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
         if( total2 > peak2 ) {
            peak2 = total2;
         }
         if( total4 > peak4 ) {
            peak4 = total4;
         }
         residue = total1 * invPeriod;
         residueSq = residue * residue;
         moment2 = total2 - dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
         /* Rebuild once either central moment falls below 1% of the largest
          * shifted sum of its power held since the last rebuild. That catches a
          * shift several sigma stale, where the expansion above cancels as
          * (u/sigma)^4, and a series decaying back onto the shift or an outlier
          * leaving the window, which leave current sums made mostly of rounding
          * that scales with the peaks.
          */
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0 ) {
            barsSinceReseed = reseedPeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += inReal[j];
            }
            shift = tempReal * invPeriod;
            total1 = 0.0;
            total2 = 0.0;
            total3 = 0.0;
            total4 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               dev = inReal[j] - shift;
               dev2 = dev * dev;
               total1 += dev;
               total2 += dev2;
               total3 += dev2 * dev;
               total4 += dev2 * dev2;
            }
            residue = total1 * invPeriod;
            residueSq = residue * residue;
            moment2 = total2 - dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            /* The left-to-right sum misses the mean by many ulps at a long
             * period, and a window whose spread is under that miss would fire a
             * trigger again on every bar. The residue just measured is the
             * miss: adding it back lands within about an ulp of the mean, where
             * a flat window's deviations are exactly 0.
             */
            if( moment2 < 0.01 * total2 || moment4 < 0.01 * total4 ) {
               shift += residue;
               total1 = 0.0;
               total2 = 0.0;
               total3 = 0.0;
               total4 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  dev = inReal[j] - shift;
                  dev2 = dev * dev;
                  total1 += dev;
                  total2 += dev2;
                  total3 += dev2 * dev;
                  total4 += dev2 * dev2;
               }
               residue = total1 * invPeriod;
               residueSq = residue * residue;
               moment2 = total2 - dPeriod * residueSq;
               moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            }
            peak2 = total2;
            peak4 = total4;
         }
         /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
          * A flat window reaches here with every deviation exactly 0, so this is
          * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
          * epsilon would be a cliff at a price level, not a noise floor (#243).
          */
         sampleVar = moment2 / (dPeriod - 1.0);
         varSquared = sampleVar * sampleVar;
         kurt = coefA * (moment4 / varSquared) - coefB;
         /* inReal and outReal may be the same buffer: read the trailing value
          * before the output write.
          */
         dev = inReal[trailingIdx] - shift;
         dev2 = dev * dev;
         total1 -= dev;
         total2 -= dev2;
         total3 -= dev2 * dev;
         total4 -= dev2 * dev2;
         trailingIdx += 1;
         outReal[outIdx++ * outStride] = kurt;
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capX = i - trailingIdx + 1;
      if( capX < 1 || capX > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int physX = 1;
      while( physX < capX ) {
         physX <<= 1;
      }
      double[] capX_inReal = new double[physX];
      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {
         capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.shift = shift;
      sp.total1 = total1;
      sp.total2 = total2;
      sp.total3 = total3;
      sp.total4 = total4;
      sp.dPeriod = dPeriod;
      sp.coefA = coefA;
      sp.coefB = coefB;
      sp.invPeriod = invPeriod;
      sp.peak2 = peak2;
      sp.peak4 = peak4;
      sp.trailingIdx = trailingIdx;
      sp.nbInitialElementNeeded = nbInitialElementNeeded;
      sp.barsSinceReseed = barsSinceReseed;
      sp.reseedPeriod = reseedPeriod;
      sp.j = j;
      sp.i = i;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   private RetCode kurtosisOpenSinkFrame( KurtosisStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      double tempReal = 0;
      double shift;
      double total1;
      double total2;
      double total3;
      double total4;
      double dev;
      double dev2;
      double residue;
      double residueSq;
      double moment2;
      double moment4;
      double sampleVar;
      double varSquared;
      double dPeriod;
      double coefA;
      double coefB;
      double invPeriod;
      double kurt;
      double peak2;
      double peak4;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart = 0;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      int reseedPeriod;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 4 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* G2, the sample-adjusted Fisher excess kurtosis. The coefficients are
       * computed in double: at the top of the parameter range coefA's denominator
       * (n-1)(n-2)(n-3) is ~1e12, far past what an int holds.
       *
       * The (n-2)(n-3) denominators are why the range starts at 4 rather than 1.
       * The argument contract rejects anything below it, and the n-1 lookback
       * guarantees a full window at the first emitted bar, so the estimator is
       * never handed fewer than four points and needs no runtime branch for it.
       */
      dPeriod = (double)optInTimePeriod;
      coefA = dPeriod * (dPeriod + 1.0) / ((dPeriod - 1.0) * (dPeriod - 2.0) * (dPeriod - 3.0));
      coefB = 3.0 * (dPeriod - 1.0) * (dPeriod - 1.0) / ((dPeriod - 2.0) * (dPeriod - 3.0));
      invPeriod = 1.0 / dPeriod;
      /* Deviations are measured against a shift near the window, so the running
       * sums stay at deviation scale instead of at price scale, and the central
       * moments are recovered from them by the binomial expansion below. The
       * period bounds the rounding the slide accumulates and is the only way out
       * of a NaN or Inf input, on which every trigger comparison is false; a stale
       * shift is caught by the triggers in the loop, not by this.
       */
      reseedPeriod = 32 * optInTimePeriod;
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = inReal[trailingIdx];
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      total4 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         dev = inReal[j] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = reseedPeriod;
      peak2 = total2;
      peak4 = total4;
      while( i < endIdx ) {
         dev = inReal[i] - shift;
         dev2 = dev * dev;
         total1 += dev;
         total2 += dev2;
         total3 += dev2 * dev;
         total4 += dev2 * dev2;
         if( total2 > peak2 ) {
            peak2 = total2;
         }
         if( total4 > peak4 ) {
            peak4 = total4;
         }
         residue = total1 * invPeriod;
         residueSq = residue * residue;
         moment2 = total2 - dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
         /* Rebuild once either central moment falls below 1% of the largest
          * shifted sum of its power held since the last rebuild. That catches a
          * shift several sigma stale, where the expansion above cancels as
          * (u/sigma)^4, and a series decaying back onto the shift or an outlier
          * leaving the window, which leave current sums made mostly of rounding
          * that scales with the peaks.
          */
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0 ) {
            barsSinceReseed = reseedPeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += inReal[j];
            }
            shift = tempReal * invPeriod;
            total1 = 0.0;
            total2 = 0.0;
            total3 = 0.0;
            total4 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               dev = inReal[j] - shift;
               dev2 = dev * dev;
               total1 += dev;
               total2 += dev2;
               total3 += dev2 * dev;
               total4 += dev2 * dev2;
            }
            residue = total1 * invPeriod;
            residueSq = residue * residue;
            moment2 = total2 - dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            /* The left-to-right sum misses the mean by many ulps at a long
             * period, and a window whose spread is under that miss would fire a
             * trigger again on every bar. The residue just measured is the
             * miss: adding it back lands within about an ulp of the mean, where
             * a flat window's deviations are exactly 0.
             */
            if( moment2 < 0.01 * total2 || moment4 < 0.01 * total4 ) {
               shift += residue;
               total1 = 0.0;
               total2 = 0.0;
               total3 = 0.0;
               total4 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  dev = inReal[j] - shift;
                  dev2 = dev * dev;
                  total1 += dev;
                  total2 += dev2;
                  total3 += dev2 * dev;
                  total4 += dev2 * dev2;
               }
               residue = total1 * invPeriod;
               residueSq = residue * residue;
               moment2 = total2 - dPeriod * residueSq;
               moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
            }
            peak2 = total2;
            peak4 = total4;
         }
         /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
          * A flat window reaches here with every deviation exactly 0, so this is
          * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
          * epsilon would be a cliff at a price level, not a noise floor (#243).
          */
         sampleVar = moment2 / (dPeriod - 1.0);
         varSquared = sampleVar * sampleVar;
         kurt = coefA * (moment4 / varSquared) - coefB;
         /* inReal and outReal may be the same buffer: read the trailing value
          * before the output write.
          */
         dev = inReal[trailingIdx] - shift;
         dev2 = dev * dev;
         total1 -= dev;
         total2 -= dev2;
         total3 -= dev2 * dev;
         total4 -= dev2 * dev2;
         trailingIdx += 1;
         outIdx += 1;
         i += 1;
      }
      dev = inReal[i] - shift;
      dev2 = dev * dev;
      total1 += dev;
      total2 += dev2;
      total3 += dev2 * dev;
      total4 += dev2 * dev2;
      if( total2 > peak2 ) {
         peak2 = total2;
      }
      if( total4 > peak4 ) {
         peak4 = total4;
      }
      residue = total1 * invPeriod;
      residueSq = residue * residue;
      moment2 = total2 - dPeriod * residueSq;
      moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
      /* Rebuild once either central moment falls below 1% of the largest
       * shifted sum of its power held since the last rebuild. That catches a
       * shift several sigma stale, where the expansion above cancels as
       * (u/sigma)^4, and a series decaying back onto the shift or an outlier
       * leaving the window, which leave current sums made mostly of rounding
       * that scales with the peaks.
       */
      barsSinceReseed -= 1;
      if( moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0 ) {
         barsSinceReseed = reseedPeriod;
         windowStart = i - nbInitialElementNeeded;
         tempReal = 0.0;
         for( j = windowStart; j <= i; j += 1 ) {
            tempReal += inReal[j];
         }
         shift = tempReal * invPeriod;
         total1 = 0.0;
         total2 = 0.0;
         total3 = 0.0;
         total4 = 0.0;
         for( j = windowStart; j <= i; j += 1 ) {
            dev = inReal[j] - shift;
            dev2 = dev * dev;
            total1 += dev;
            total2 += dev2;
            total3 += dev2 * dev;
            total4 += dev2 * dev2;
         }
         residue = total1 * invPeriod;
         residueSq = residue * residue;
         moment2 = total2 - dPeriod * residueSq;
         moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
         /* The left-to-right sum misses the mean by many ulps at a long
          * period, and a window whose spread is under that miss would fire a
          * trigger again on every bar. The residue just measured is the
          * miss: adding it back lands within about an ulp of the mean, where
          * a flat window's deviations are exactly 0.
          */
         if( moment2 < 0.01 * total2 || moment4 < 0.01 * total4 ) {
            shift += residue;
            total1 = 0.0;
            total2 = 0.0;
            total3 = 0.0;
            total4 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               dev = inReal[j] - shift;
               dev2 = dev * dev;
               total1 += dev;
               total2 += dev2;
               total3 += dev2 * dev;
               total4 += dev2 * dev2;
            }
            residue = total1 * invPeriod;
            residueSq = residue * residue;
            moment2 = total2 - dPeriod * residueSq;
            moment4 = Math.fma(6.0 * residueSq, total2, total4 - 4.0 * residue * total3) - 3.0 * dPeriod * residueSq * residueSq;
         }
         peak2 = total2;
         peak4 = total4;
      }
      /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
       * A flat window reaches here with every deviation exactly 0, so this is
       * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
       * epsilon would be a cliff at a price level, not a noise floor (#243).
       */
      sampleVar = moment2 / (dPeriod - 1.0);
      varSquared = sampleVar * sampleVar;
      kurt = coefA * (moment4 / varSquared) - coefB;
      /* inReal and outReal may be the same buffer: read the trailing value
       * before the output write.
       */
      dev = inReal[trailingIdx] - shift;
      dev2 = dev * dev;
      total1 -= dev;
      total2 -= dev2;
      total3 -= dev2 * dev;
      total4 -= dev2 * dev2;
      trailingIdx += 1;
      outReal[0] = kurt;
      outIdx += 1;
      i += 1;
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capX = i - trailingIdx + 1;
      if( capX < 1 || capX > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int physX = 1;
      while( physX < capX ) {
         physX <<= 1;
      }
      double[] capX_inReal = new double[physX];
      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {
         capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.shift = shift;
      sp.total1 = total1;
      sp.total2 = total2;
      sp.total3 = total3;
      sp.total4 = total4;
      sp.dPeriod = dPeriod;
      sp.coefA = coefA;
      sp.coefB = coefB;
      sp.invPeriod = invPeriod;
      sp.peak2 = peak2;
      sp.peak4 = peak4;
      sp.trailingIdx = trailingIdx;
      sp.nbInitialElementNeeded = nbInitialElementNeeded;
      sp.barsSinceReseed = barsSinceReseed;
      sp.reseedPeriod = reseedPeriod;
      sp.j = j;
      sp.i = i;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[0];
      return RetCode.SUCCESS;
   }
   /* kurtosisOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   KurtosisStream kurtosisOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      KurtosisStream sp = new KurtosisStream(this);
      RetCode retCode = kurtosisOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("KURTOSIS openAndFill", inReal.length, startIdx, kurtosisLookback(optInTimePeriod));
      }
      throw streamFailure("KURTOSIS openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind kurtosisOpen (composition seam). */
   KurtosisStream kurtosisOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      KurtosisStream sp = new KurtosisStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = kurtosisOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("KURTOSIS open", inReal.length, startIdx, kurtosisLookback(optInTimePeriod));
      }
      throw streamFailure("KURTOSIS open", retCode);
   }
   /**
    * Open a live KURTOSIS stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#kurtosis} at that bar.
    * <p>The history must hold at least {@code kurtosisLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public KurtosisStream kurtosisOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("KURTOSIS open", "inReal", inReal);
      requireHistory("KURTOSIS open", inReal.length);
      return kurtosisOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#kurtosisOpen} that also fills the output array(s) bit-identically
    * to {@link Core#kurtosis} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link KurtosisStream#outRange()}.
    */
   public KurtosisStream kurtosisOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("KURTOSIS openAndFill", "inReal", inReal);
      requireHistory("KURTOSIS openAndFill", inReal.length);
      int guardOutLen = openFillCount("KURTOSIS openAndFill", inReal.length, kurtosisLookback(optInTimePeriod));
      requireLength("KURTOSIS openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("KURTOSIS openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return kurtosisOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
