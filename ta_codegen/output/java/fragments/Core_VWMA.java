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
 *  072026 MF,CC  First version (#131).
 *  080926 MF,CC  Allow period of 1. Just copy input into output.
 *  092526 MF,CC  #446 exact zero sums on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero count.
 *  102326 MF,CC  #554 rare reset.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 */

   /**
    * Number of leading input bars {@link Core#vwma} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int vwmaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#vwma}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int vwmaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( vwmaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode vwmaImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     double inVolume[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double sumPV;
      double sumV;
      double tempReal;
      double trailingPV;
      double trailingVolume;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int resumInterval;
      double t0;
      double t1;
      double t2;
      double t3;
      double u0;
      double u1;
      double u2;
      double u3;
      int zeroCount;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = (int)(optInTimePeriod - 1);
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* No smoothing at period of 1: the output is a copy of the input
       * (same convention as TA_MA for every MAType). Explicit because
       * (P*V)/V round-trips only ~97% of the time in IEEE double, and
       * because a lone zero volume must give the price, not NaN.
       */
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         i = startIdx;
         while( i <= (int)endIdx ) {
            outReal[outIdx++] = inReal[i++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      /* Add-up the initial period, except for the last value.
       *
       * The price*volume product is kept in its own statement so no compiler may
       * contract it into an FMA: that would make this function disagree with the
       * Rust/Java backends under the cross-language bitwise gate, and with the
       * two-TA_SMA composite reference.
       */
      sumPV = 0.0;
      sumV = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      /* Zero-volume bars in the window. Once they fill it both sums are exactly
       * zero, where add-then-subtract would leave the rounding residue of the bars
       * that departed, of either sign. The test is fabs(v) <= 0.0 rather than
       * == 0.0: the same result, NaN included, from one flag instead of two.
       */
      zeroCount = 0;
      i = trailingIdx;
      if( optInTimePeriod > 1 ) {
         while( i < startIdx ) {
            tempReal = inReal[i] * inVolume[i];
            sumPV += tempReal;
            sumV += inVolume[i];
            zeroCount += (Math.abs(inVolume[i]) <= 0.0) ? 1 : 0;
            i = i + 1;
         }
      }
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows the inReal and
       * outReal to be the same buffer.
       *
       * Up to the first dead window, sma.c's running-sum order is what makes
       * this bit-identical to SMA(inReal*inVolume)/SMA(inVolume). The leaving
       * values start at 0.0, so the first step is the exact add that ends
       * sma.c's seed.
       */
      trailingPV = 0.0;
      trailingVolume = 0.0;
      outIdx = 0;
      resumInterval = 4096;
      while( resumInterval < 32 * (int)optInTimePeriod ) {
         resumInterval <<= 1;
      }
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         while( i <= runEndIdx ) {
            tempReal = inReal[i] * inVolume[i];
            sumPV += tempReal - trailingPV;
            sumV += inVolume[i] - trailingVolume;
            zeroCount += (Math.abs(inVolume[i]) <= 0.0) ? 1 : 0;
            i = i + 1;
            /* Read the trailing values before writing the output, since the caller
             * may pass the same buffer for an input and the output.
             */
            trailingVolume = inVolume[trailingIdx];
            trailingPV = inReal[trailingIdx] * trailingVolume;
            /* Each branch writes its own output: a branch that only zeroes the sums
             * is if-converted into a mask on their dependency chain, hint or not.
             */
            if( zeroCount >= optInTimePeriod ) {
               /* Zero only the sums: the departing bar still leaves through
                * trailingPV on the next step, and a non-finite price times its zero
                * volume is NaN, not zero.
                */
               sumPV = 0.0;
               sumV = 0.0;
               outReal[outIdx] = sumPV / (double)optInTimePeriod / (sumV / (double)optInTimePeriod);
            } else {
               outReal[outIdx] = sumPV / (double)optInTimePeriod / (sumV / (double)optInTimePeriod);
            }
            zeroCount -= (Math.abs(trailingVolume) <= 0.0) ? 1 : 0;
            trailingIdx = trailingIdx + 1;
            outIdx = outIdx + 1;
         }
         /* sma.c's re-sum of each sum's previous window, in its order. */
         if( i <= endIdx ) {
            t0 = trailingPV;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - lookbackTotal;
            while( j + 3 < i ) {
               tempReal = inReal[j] * inVolume[j];
               t1 += tempReal;
               tempReal = inReal[j + 1] * inVolume[j + 1];
               t2 += tempReal;
               tempReal = inReal[j + 2] * inVolume[j + 2];
               t3 += tempReal;
               tempReal = inReal[j + 3] * inVolume[j + 3];
               t0 += tempReal;
               j += 4;
            }
            if( j < i ) {
               tempReal = inReal[j] * inVolume[j];
               t1 += tempReal;
            }
            if( j + 1 < i ) {
               tempReal = inReal[j + 1] * inVolume[j + 1];
               t2 += tempReal;
            }
            if( j + 2 < i ) {
               tempReal = inReal[j + 2] * inVolume[j + 2];
               t3 += tempReal;
            }
            for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumPV = t0 + t1 + (t2 + t3);
            u0 = trailingVolume;
            u1 = 0.0;
            u2 = 0.0;
            u3 = 0.0;
            j = i - lookbackTotal;
            while( j + 3 < i ) {
               u1 += inVolume[j];
               u2 += inVolume[j + 1];
               u3 += inVolume[j + 2];
               u0 += inVolume[j + 3];
               j += 4;
            }
            if( j < i ) {
               u1 += inVolume[j];
            }
            if( j + 1 < i ) {
               u2 += inVolume[j + 1];
            }
            if( j + 2 < i ) {
               u3 += inVolume[j + 2];
            }
            for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
               tempReal = u0;
               u0 = u1;
               u1 = u2;
               u2 = u3;
               u3 = tempReal;
            }
            sumV = u0 + u1 + (u2 + u3);
            runEndIdx = i + resumInterval - 1;
         }
      }
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode vwmaImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     float inVolume[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double sumPV;
      double sumV;
      double tempReal;
      double trailingPV;
      double trailingVolume;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int resumInterval;
      double t0;
      double t1;
      double t2;
      double t3;
      double u0;
      double u1;
      double u2;
      double u3;
      int zeroCount;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = (int)(optInTimePeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         i = startIdx;
         while( i <= (int)endIdx ) {
            outReal[outIdx++] = (double)inReal[i++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      sumPV = 0.0;
      sumV = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      zeroCount = 0;
      i = trailingIdx;
      if( optInTimePeriod > 1 ) {
         while( i < startIdx ) {
            tempReal = (double)inReal[i] * (double)inVolume[i];
            sumPV += tempReal;
            sumV += (double)inVolume[i];
            zeroCount += (Math.abs((double)inVolume[i]) <= 0.0) ? 1 : 0;
            i = i + 1;
         }
      }
      trailingPV = 0.0;
      trailingVolume = 0.0;
      outIdx = 0;
      resumInterval = 4096;
      while( resumInterval < 32 * (int)optInTimePeriod ) {
         resumInterval <<= 1;
      }
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         while( i <= runEndIdx ) {
            tempReal = (double)inReal[i] * (double)inVolume[i];
            sumPV += tempReal - trailingPV;
            sumV += (double)inVolume[i] - trailingVolume;
            zeroCount += (Math.abs((double)inVolume[i]) <= 0.0) ? 1 : 0;
            i = i + 1;
            trailingVolume = (double)inVolume[trailingIdx];
            trailingPV = (double)inReal[trailingIdx] * trailingVolume;
            if( zeroCount >= optInTimePeriod ) {
               sumPV = 0.0;
               sumV = 0.0;
               outReal[outIdx] = sumPV / (double)optInTimePeriod / (sumV / (double)optInTimePeriod);
            } else {
               outReal[outIdx] = sumPV / (double)optInTimePeriod / (sumV / (double)optInTimePeriod);
            }
            zeroCount -= (Math.abs(trailingVolume) <= 0.0) ? 1 : 0;
            trailingIdx = trailingIdx + 1;
            outIdx = outIdx + 1;
         }
         if( i <= endIdx ) {
            t0 = trailingPV;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - lookbackTotal;
            while( j + 3 < i ) {
               tempReal = (double)inReal[j] * (double)inVolume[j];
               t1 += tempReal;
               tempReal = (double)inReal[j + 1] * (double)inVolume[j + 1];
               t2 += tempReal;
               tempReal = (double)inReal[j + 2] * (double)inVolume[j + 2];
               t3 += tempReal;
               tempReal = (double)inReal[j + 3] * (double)inVolume[j + 3];
               t0 += tempReal;
               j += 4;
            }
            if( j < i ) {
               tempReal = (double)inReal[j] * (double)inVolume[j];
               t1 += tempReal;
            }
            if( j + 1 < i ) {
               tempReal = (double)inReal[j + 1] * (double)inVolume[j + 1];
               t2 += tempReal;
            }
            if( j + 2 < i ) {
               tempReal = (double)inReal[j + 2] * (double)inVolume[j + 2];
               t3 += tempReal;
            }
            for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumPV = t0 + t1 + (t2 + t3);
            u0 = trailingVolume;
            u1 = 0.0;
            u2 = 0.0;
            u3 = 0.0;
            j = i - lookbackTotal;
            while( j + 3 < i ) {
               u1 += (double)inVolume[j];
               u2 += (double)inVolume[j + 1];
               u3 += (double)inVolume[j + 2];
               u0 += (double)inVolume[j + 3];
               j += 4;
            }
            if( j < i ) {
               u1 += (double)inVolume[j];
            }
            if( j + 1 < i ) {
               u2 += (double)inVolume[j + 1];
            }
            if( j + 2 < i ) {
               u3 += (double)inVolume[j + 2];
            }
            for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
               tempReal = u0;
               u0 = u1;
               u1 = u2;
               u2 = u3;
               u3 = tempReal;
            }
            sumV = u0 + u1 + (u2 + u3);
            runEndIdx = i + resumInterval - 1;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Volume Weighted Moving Average: the mean price over a trailing window of
    * {@code optInTimePeriod} bars, each bar weighted by its own volume. Heavily
    * traded bars pull the average toward their price; quiet bars barely move
    * it. Read like any moving average — price above is strength, below is
    * weakness. Against a plain <a
    * href="https://ta-lib.org/functions/sma">{@code SMA}</a> of the same window
    * it leads on high-volume moves and lags on low-volume drift, so the gap
    * between the two lines measures how volume-confirmed a move is. It has no
    * attributable inventor — charting-package folklore — and every published
    * definition agrees, so there is no competing variant.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/vwma">ta-lib.org/functions/vwma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input, whatever the volume.</li>
    * <li>Volume is expected to be non-negative. Individual zero-volume bars are fine: a bar that did not trade simply carries no weight, and the average stays well defined as long as some bar in the window has volume. At a period of 2 or more, a window in which <i>every</i> volume is zero has no weights at all; the weighted mean is then undefined and that element is NaN, as it is in every other implementation. Series carrying no volume on any bar, such as cash-index feeds, are outside what a volume-weighted average can describe — use SMA or WMA there.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#vwmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price series, close by convention.
    * @param inVolume Volume of each bar.
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Volume weighted moving average of the input. Must hold at
    *        least {@code endIdx - max(startIdx, vwmaLookback(...)) + 1} values, and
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
    * @see Core#sma
    * @see Core#wma
    * @see Core#ma
    * @see Core#obv
    */
   public OutRange vwma( int startIdx,
                         int endIdx,
                         double inReal[],
                         double inVolume[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("VWMA", startIdx, endIdx);
      int guardStart = clampedStart("VWMA", startIdx, vwmaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("VWMA", "inReal", inReal, guardInLen);
      requireLength("VWMA", "inVolume", inVolume, guardInLen);
      requireLength("VWMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = vwmaImpl(startIdx, endIdx, inReal, inVolume, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("VWMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Volume Weighted Moving Average: the mean price over a trailing window of
    * {@code optInTimePeriod} bars, each bar weighted by its own volume. Heavily
    * traded bars pull the average toward their price; quiet bars barely move
    * it. Read like any moving average — price above is strength, below is
    * weakness. Against a plain <a
    * href="https://ta-lib.org/functions/sma">{@code SMA}</a> of the same window
    * it leads on high-volume moves and lags on low-volume drift, so the gap
    * between the two lines measures how volume-confirmed a move is. It has no
    * attributable inventor — charting-package folklore — and every published
    * definition agrees, so there is no competing variant.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/vwma">ta-lib.org/functions/vwma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input, whatever the volume.</li>
    * <li>Volume is expected to be non-negative. Individual zero-volume bars are fine: a bar that did not trade simply carries no weight, and the average stays well defined as long as some bar in the window has volume. At a period of 2 or more, a window in which <i>every</i> volume is zero has no weights at all; the weighted mean is then undefined and that element is NaN, as it is in every other implementation. Series carrying no volume on any bar, such as cash-index feeds, are outside what a volume-weighted average can describe — use SMA or WMA there.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#vwmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price series, close by convention.
    * @param inVolume Volume of each bar.
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Volume weighted moving average of the input. Must hold at
    *        least {@code endIdx - max(startIdx, vwmaLookback(...)) + 1} values, and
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
    * @see Core#sma
    * @see Core#wma
    * @see Core#ma
    * @see Core#obv
    */
   public OutRange vwma( int startIdx,
                         int endIdx,
                         float inReal[],
                         float inVolume[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("VWMA", startIdx, endIdx);
      int guardStart = clampedStart("VWMA", startIdx, vwmaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("VWMA", "inReal", inReal, guardInLen);
      requireLength("VWMA", "inVolume", inVolume, guardInLen);
      requireLength("VWMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = vwmaImpl(startIdx, endIdx, inReal, inVolume, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("VWMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using vwma_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live VWMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#vwma} over the same series.
    * Open with {@link Core#vwmaOpen}; there is no close — the handle is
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
   public static final class VwmaStream {
      private Core core;
      private int optInTimePeriod;
      private double sumPV;
      private double sumV;
      private int lookbackTotal;
      private int zeroCount;
      private int resumIntervalMask;
      private int advancedCount;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_inReal;
      private double[] ring_trailingIdx_inVolume;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private VwmaStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#vwma} reports over the same bars: the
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
            throw failure("VWMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private VwmaStream( VwmaStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.sumPV = other.sumPV;
         this.sumV = other.sumV;
         this.lookbackTotal = other.lookbackTotal;
         this.zeroCount = other.zeroCount;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_inReal = other.ring_trailingIdx_inReal.clone();
         this.ring_trailingIdx_inVolume = other.ring_trailingIdx_inVolume.clone();
         this.cur_outReal = other.cur_outReal;
         this.nextEvent = other.nextEvent;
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
      public double update( double inReal, double inVolume ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inReal) && Double.isFinite(inVolume) ) {
            core.vwmaStepImpl(this, inReal, inVolume);
            this.outRangeCount++;
         } else {
            updateEvent(inReal, inVolume);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( this.optInTimePeriod != 1 ) {
            if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 ) {
               this.sumPV = vwmaRefresh(this);
               this.sumV = vwmaRefresh2(this);
            }
            int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
            if( next < nextEvent )
               nextEvent = next;
         }
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inReal, double inVolume ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("VWMA update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) || !Double.isFinite(inVolume) )
            throw nonFiniteBar("VWMA update", !Double.isFinite(inReal) ? "inReal" : "inVolume");
         core.vwmaStepImpl(this, inReal, inVolume);
         this.outRangeCount++;
         runEvents();
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inReal, double inVolume ) {
         if( !Double.isFinite(inReal) || !Double.isFinite(inVolume) )
            throw nonFiniteBar("VWMA peek", !Double.isFinite(inReal) ? "inReal" : "inVolume");
         VwmaStream sp = this;
         double tempReal;
         double pvSum;
         double vSum;
         double trailingPV;
         double trailingVolume;
         double cur_outReal;
         double sumPV = sp.sumPV;
         double sumV = sp.sumV;
         int zeroCount = sp.zeroCount;
         if( sp.optInTimePeriod == 1 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         trailingVolume = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
         trailingPV = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] * trailingVolume;
         tempReal = inReal * inVolume;
         pvSum = sumPV + (tempReal - trailingPV);
         vSum = sumV + (inVolume - trailingVolume);
         zeroCount += (Math.abs(inVolume) <= 0.0) ? 1 : 0;
         zeroCount -= (Math.abs(trailingVolume) <= 0.0) ? 1 : 0;
         if( zeroCount >= sp.optInTimePeriod ) {
            pvSum = 0.0;
            vSum = 0.0;
            cur_outReal = pvSum / (double)sp.optInTimePeriod / (vSum / (double)sp.optInTimePeriod);
         } else {
            cur_outReal = pvSum / (double)sp.optInTimePeriod / (vSum / (double)sp.optInTimePeriod);
         }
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
      public VwmaStream clone() {
         return new VwmaStream(this);
      }
   }
   private static double vwmaRefresh( VwmaStream sp )
   {
      double tempReal;
      double pv;
      double t0;
      double t1;
      double t2;
      double t3;
      double u0;
      double u1;
      double u2;
      double u3;
      int j;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] * sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      u3 = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         pv = sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         tempReal = t0 + pv;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
         tempReal = u0 + sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         u0 = u1;
         u1 = u2;
         u2 = u3;
         u3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static double vwmaRefresh2( VwmaStream sp )
   {
      double tempReal;
      double pv;
      double t0;
      double t1;
      double t2;
      double t3;
      double u0;
      double u1;
      double u2;
      double u3;
      int j;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] * sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      u3 = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         pv = sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         tempReal = t0 + pv;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
         tempReal = u0 + sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         u0 = u1;
         u1 = u2;
         u2 = u3;
         u3 = tempReal;
      }
      return u0 + u1 + (u2 + u3);
   }

   private void vwmaStepImpl( VwmaStream sp, double inReal, double inVolume )
   {
      double tempReal;
      double pvSum;
      double vSum;
      double trailingPV;
      double trailingVolume;
      int ringPosL_trailingIdx;
      int ringCapL_trailingIdx;
      if( sp.optInTimePeriod == 1 ) {
         sp.cur_outReal = inReal;
         return ;
      }
      trailingVolume = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
      trailingPV = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] * trailingVolume;
      tempReal = inReal * inVolume;
      pvSum = sp.sumPV + (tempReal - trailingPV);
      vSum = sp.sumV + (inVolume - trailingVolume);
      sp.sumPV = pvSum;
      sp.sumV = vSum;
      sp.zeroCount += (Math.abs(inVolume) <= 0.0) ? 1 : 0;
      sp.zeroCount -= (Math.abs(trailingVolume) <= 0.0) ? 1 : 0;
      if( sp.zeroCount >= sp.optInTimePeriod ) {
         sp.sumPV = 0.0;
         sp.sumV = 0.0;
         pvSum = 0.0;
         vSum = 0.0;
         sp.cur_outReal = pvSum / (double)sp.optInTimePeriod / (vSum / (double)sp.optInTimePeriod);
      } else {
         sp.cur_outReal = pvSum / (double)sp.optInTimePeriod / (vSum / (double)sp.optInTimePeriod);
      }
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
      sp.ring_trailingIdx_inVolume[ringPosL_trailingIdx] = inVolume;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private RetCode vwmaOpenImpl( VwmaStream sp, double inReal[], double inVolume[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double sumPV;
      double sumV;
      double tempReal = 0;
      double pv = 0;
      double pvSum = 0;
      double vSum = 0;
      double trailingPV = 0;
      double trailingVolume = 0;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      double u0 = 0;
      double u1 = 0;
      double u2 = 0;
      double u3 = 0;
      int i;
      int j = 0;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int zeroCount;
      int resumInterval;
      int barsUntilResum;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inVolume.length != inReal.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 ) {
         int fillLb = vwmaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.optInTimePeriod = optInTimePeriod;
         sp.sumPV = 0.0;
         sp.sumV = 0.0;
         sp.lookbackTotal = 0;
         sp.zeroCount = 0;
         sp.resumIntervalMask = 0;
         sp.advancedCount = 0;
         sp.ringPos_trailingIdx = 0;
         sp.ringCap_trailingIdx = 0;
         sp.ring_trailingIdx_inReal = new double[1];
         sp.ring_trailingIdx_inVolume = new double[1];
         outBegIdx.value = fillLb;
         outNBElement.value = historyLen - fillLb;
         if( outStride == 0 ) {
            outReal[0] = inReal[historyLen - 1];
         } else {
            for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {
               outReal[fillIdx] = inReal[fillLb + fillIdx];
            }
         }
         sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
         return RetCode.SUCCESS;
      }
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      sumPV = 0.0;
      sumV = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      zeroCount = 0;
      i = trailingIdx;
      while( i <= startIdx ) {
         tempReal = inReal[i] * inVolume[i];
         sumPV += tempReal;
         sumV += inVolume[i];
         zeroCount += (Math.abs(inVolume[i]) <= 0.0) ? 1 : 0;
         i = i + 1;
      }
      outIdx = 0;
      if( zeroCount >= optInTimePeriod ) {
         sumPV = 0.0;
         sumV = 0.0;
      }
      outReal[outIdx * outStride] = sumPV / (double)optInTimePeriod / (sumV / (double)optInTimePeriod);
      outIdx += 1;
      barsUntilResum = resumInterval;
      /* The batch's steps, the leaving bar read at its step, and its re-sums
       * from the bars before i.
       */
      while( i <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = inReal[trailingIdx] * inVolume[trailingIdx];
            u0 = 0.0;
            u1 = 0.0;
            u2 = 0.0;
            u3 = inVolume[trailingIdx];
            for( j = i - lookbackTotal; j < i; j += 1 ) {
               pv = inReal[j] * inVolume[j];
               tempReal = t0 + pv;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
               tempReal = u0 + inVolume[j];
               u0 = u1;
               u1 = u2;
               u2 = u3;
               u3 = tempReal;
            }
            sumPV = t0 + t1 + (t2 + t3);
            sumV = u0 + u1 + (u2 + u3);
         }
         trailingVolume = inVolume[trailingIdx];
         trailingPV = inReal[trailingIdx] * trailingVolume;
         trailingIdx = trailingIdx + 1;
         tempReal = inReal[i] * inVolume[i];
         pvSum = sumPV + (tempReal - trailingPV);
         vSum = sumV + (inVolume[i] - trailingVolume);
         sumPV = pvSum;
         sumV = vSum;
         zeroCount += (Math.abs(inVolume[i]) <= 0.0) ? 1 : 0;
         zeroCount -= (Math.abs(trailingVolume) <= 0.0) ? 1 : 0;
         i = i + 1;
         if( zeroCount >= optInTimePeriod ) {
            sumPV = 0.0;
            sumV = 0.0;
            pvSum = 0.0;
            vSum = 0.0;
            outReal[outIdx * outStride] = pvSum / (double)optInTimePeriod / (vSum / (double)optInTimePeriod);
         } else {
            outReal[outIdx * outStride] = pvSum / (double)optInTimePeriod / (vSum / (double)optInTimePeriod);
         }
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingIdx = i - trailingIdx;
      if( cap_trailingIdx < 1 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingIdx < (int)(lookbackTotal) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inReal = new double[allocN_trailingIdx];
      System.arraycopy(inReal, historyLen - cap_trailingIdx, capRing_trailingIdx_inReal, 0, cap_trailingIdx);
      double[] capRing_trailingIdx_inVolume = new double[allocN_trailingIdx];
      System.arraycopy(inVolume, historyLen - cap_trailingIdx, capRing_trailingIdx_inVolume, 0, cap_trailingIdx);
      sp.optInTimePeriod = optInTimePeriod;
      sp.sumPV = sumPV;
      sp.sumV = sumV;
      sp.lookbackTotal = lookbackTotal;
      sp.zeroCount = zeroCount;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
      sp.ring_trailingIdx_inVolume = capRing_trailingIdx_inVolume;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* vwmaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   VwmaStream vwmaOpenAndFillInternal( double inReal[], double inVolume[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      VwmaStream sp = new VwmaStream(this);
      RetCode retCode = vwmaOpenImpl(sp, inReal, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("VWMA openAndFill", inReal.length, startIdx, vwmaLookback(optInTimePeriod));
      }
      throw streamFailure("VWMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind vwmaOpen (composition seam). */
   VwmaStream vwmaOpenInternal( double inReal[], double inVolume[], int startIdx, int optInTimePeriod )
   {
      VwmaStream sp = new VwmaStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = vwmaOpenImpl(sp, inReal, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("VWMA open", inReal.length, startIdx, vwmaLookback(optInTimePeriod));
      }
      throw streamFailure("VWMA open", retCode);
   }
   /**
    * Open a live VWMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#vwma} at that bar.
    * <p>The history must hold at least {@code vwmaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public VwmaStream vwmaOpen( double inReal[], double inVolume[], int optInTimePeriod )
   {
      requireArgument("VWMA open", "inReal", inReal);
      requireHistory("VWMA open", inReal.length);
      requireArgument("VWMA open", "inVolume", inVolume);
      requireHistoryLength("VWMA open", "inVolume", inVolume.length, inReal.length);
      return vwmaOpenInternal(inReal, inVolume, 0, optInTimePeriod);
   }
   /**
    * {@link Core#vwmaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#vwma} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link VwmaStream#outRange()}.
    */
   public VwmaStream vwmaOpenAndFill( double inReal[], double inVolume[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("VWMA openAndFill", "inReal", inReal);
      requireHistory("VWMA openAndFill", inReal.length);
      requireArgument("VWMA openAndFill", "inVolume", inVolume);
      int guardOutLen = openFillCount("VWMA openAndFill", inReal.length, vwmaLookback(optInTimePeriod));
      requireHistoryLength("VWMA openAndFill", "inVolume", inVolume.length, inReal.length);
      requireLength("VWMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal || outReal == inVolume ) {
         throw streamFailure("VWMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return vwmaOpenAndFillInternal(inReal, inVolume, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
