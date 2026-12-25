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
 *  110726 MF,CC  First version (issue #584).
 *  122326 MF,CC  The three RMA advance in one pass, without a scratch array.
 */

   /**
    * Number of leading input bars {@link Core#alligator} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInJawPeriod Number of bars in the jaw's smoothed moving average
    *        (default 13; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInJawShift Bars ahead of the computing bar at which a chart
    *        draws the jaw (default 8; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInTeethPeriod Number of bars in the teeth's smoothed moving
    *        average (default 8; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInTeethShift Bars ahead of the computing bar at which a chart
    *        draws the teeth (default 5; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInLipsPeriod Number of bars in the lips' smoothed moving average
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInLipsShift Bars ahead of the computing bar at which a chart
    *        draws the lips (default 3; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int alligatorLookback( int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift )
   {
      if( optInJawPeriod == Integer.MIN_VALUE ) {
         optInJawPeriod = 13;
      } else if( optInJawPeriod < 1 || optInJawPeriod > 100000 ) {
         return -1;
      }
      if( optInJawShift == Integer.MIN_VALUE ) {
         optInJawShift = 8;
      } else if( optInJawShift < 0 || optInJawShift > 100000 ) {
         return -1;
      }
      if( optInTeethPeriod == Integer.MIN_VALUE ) {
         optInTeethPeriod = 8;
      } else if( optInTeethPeriod < 1 || optInTeethPeriod > 100000 ) {
         return -1;
      }
      if( optInTeethShift == Integer.MIN_VALUE ) {
         optInTeethShift = 5;
      } else if( optInTeethShift < 0 || optInTeethShift > 100000 ) {
         return -1;
      }
      if( optInLipsPeriod == Integer.MIN_VALUE ) {
         optInLipsPeriod = 5;
      } else if( optInLipsPeriod < 1 || optInLipsPeriod > 100000 ) {
         return -1;
      }
      if( optInLipsShift == Integer.MIN_VALUE ) {
         optInLipsShift = 3;
      } else if( optInLipsShift < 0 || optInLipsShift > 100000 ) {
         return -1;
      }
      int jawLookback;
      int teethLookback;
      int lipsLookback;
      int lookback;
      /* Each term is exactly its leg's rma_lookback, never restated, so all three
       * legs inherit TA_FUNC_UNST_RMA. Nothing orders the periods: any leg can be
       * the longest.
       */
      jawLookback = rmaLookback(optInJawPeriod);
      teethLookback = rmaLookback(optInTeethPeriod);
      lipsLookback = rmaLookback(optInLipsPeriod);
      lookback = (jawLookback > teethLookback) ? jawLookback : teethLookback;
      return (lookback > lipsLookback) ? lookback : lipsLookback ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#alligator}.
    * <p>The values are never shifted: this describes the drawing only.
    *
    * @param optInJawPeriod Number of bars in the jaw's smoothed moving average
    *        (default 13; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInJawShift Bars ahead of the computing bar at which a chart
    *        draws the jaw (default 8; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInTeethPeriod Number of bars in the teeth's smoothed moving
    *        average (default 8; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInTeethShift Bars ahead of the computing bar at which a chart
    *        draws the teeth (default 5; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInLipsPeriod Number of bars in the lips' smoothed moving average
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInLipsShift Bars ahead of the computing bar at which a chart
    *        draws the lips (default 3; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int alligatorDisplayShift( int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, int outputIdx )
   {
      if( alligatorLookback( optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( optInJawPeriod == Integer.MIN_VALUE ) {
         optInJawPeriod = 13;
      } else if( optInJawPeriod < 1 || optInJawPeriod > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( optInJawShift == Integer.MIN_VALUE ) {
         optInJawShift = 8;
      } else if( optInJawShift < 0 || optInJawShift > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( optInTeethPeriod == Integer.MIN_VALUE ) {
         optInTeethPeriod = 8;
      } else if( optInTeethPeriod < 1 || optInTeethPeriod > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( optInTeethShift == Integer.MIN_VALUE ) {
         optInTeethShift = 5;
      } else if( optInTeethShift < 0 || optInTeethShift > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( optInLipsPeriod == Integer.MIN_VALUE ) {
         optInLipsPeriod = 5;
      } else if( optInLipsPeriod < 1 || optInLipsPeriod > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( optInLipsShift == Integer.MIN_VALUE ) {
         optInLipsShift = 3;
      } else if( optInLipsShift < 0 || optInLipsShift > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx == 0 ) {
         return optInJawShift ;
      }
      if( outputIdx == 1 ) {
         return optInTeethShift ;
      }
      return optInLipsShift ;

   }
   RetCode alligatorImpl( int startIdx,
                          int endIdx,
                          double inHigh[],
                          double inLow[],
                          int optInJawPeriod,
                          int optInJawShift,
                          int optInTeethPeriod,
                          int optInTeethShift,
                          int optInLipsPeriod,
                          int optInLipsShift,
                          MInteger outBegIdx,
                          MInteger outNBElement,
                          double outJaw[],
                          double outTeeth[],
                          double outLips[] )
   {
      int today;
      int i;
      int outIdx;
      int lookbackTotal;
      double medianPrice;
      double periodTotal;
      double jaw;
      double jawAlpha;
      double jawBeta;
      double teeth;
      double teethAlpha;
      double teethBeta;
      double lips;
      double lipsAlpha;
      double lipsBeta;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInJawPeriod == Integer.MIN_VALUE ) {
         optInJawPeriod = 13;
      } else if( optInJawPeriod < 1 || optInJawPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInJawShift == Integer.MIN_VALUE ) {
         optInJawShift = 8;
      } else if( optInJawShift < 0 || optInJawShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTeethPeriod == Integer.MIN_VALUE ) {
         optInTeethPeriod = 8;
      } else if( optInTeethPeriod < 1 || optInTeethPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTeethShift == Integer.MIN_VALUE ) {
         optInTeethShift = 5;
      } else if( optInTeethShift < 0 || optInTeethShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInLipsPeriod == Integer.MIN_VALUE ) {
         optInLipsPeriod = 5;
      } else if( optInLipsPeriod < 1 || optInLipsPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInLipsShift == Integer.MIN_VALUE ) {
         optInLipsShift = 3;
      } else if( optInLipsShift < 0 || optInLipsShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outJaw == outTeeth || outJaw == outLips || outTeeth == outLips ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Return before touching anything, so that an input which stops short of
       * endIdx is never read past its end.
       */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Each leg is exactly TA_RMA over the median price, bit for bit: keep
       * rma.c's weights, seed order and one-statement step. Each seeds at its OWN
       * lookback before startIdx, so no leg moves when another leg's period
       * changes. A caller who wants the short legs converged sets
       * TA_FUNC_UNST_RMA.
       */
      jawBeta = (double)(optInJawPeriod - 1) / (double)optInJawPeriod;
      jawAlpha = 1.0 - jawBeta;
      teethBeta = (double)(optInTeethPeriod - 1) / (double)optInTeethPeriod;
      teethAlpha = 1.0 - teethBeta;
      lipsBeta = (double)(optInLipsPeriod - 1) / (double)optInLipsPeriod;
      lipsAlpha = 1.0 - lipsBeta;
      today = startIdx - rmaLookback(optInJawPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInJawPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      jaw = periodTotal / optInJawPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         jaw = Math.fma(jawBeta, jaw, jawAlpha * medianPrice);
         today += 1;
      }
      today = startIdx - rmaLookback(optInTeethPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInTeethPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      teeth = periodTotal / optInTeethPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         teeth = Math.fma(teethBeta, teeth, teethAlpha * medianPrice);
         today += 1;
      }
      today = startIdx - rmaLookback(optInLipsPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInLipsPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      lips = periodTotal / optInLipsPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         lips = Math.fma(lipsBeta, lips, lipsAlpha * medianPrice);
         today += 1;
      }
      /* An output may be aliased onto inHigh or inLow: no store lands on a bar
       * still to be read.
       */
      outJaw[0] = jaw;
      outTeeth[0] = teeth;
      outLips[0] = lips;
      outIdx = 1;
      while( today <= endIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
         jaw = Math.fma(jawBeta, jaw, jawAlpha * medianPrice);
         teeth = Math.fma(teethBeta, teeth, teethAlpha * medianPrice);
         lips = Math.fma(lipsBeta, lips, lipsAlpha * medianPrice);
         outJaw[outIdx] = jaw;
         outTeeth[outIdx] = teeth;
         outLips[outIdx] = lips;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode alligatorImpl( int startIdx,
                          int endIdx,
                          float inHigh[],
                          float inLow[],
                          int optInJawPeriod,
                          int optInJawShift,
                          int optInTeethPeriod,
                          int optInTeethShift,
                          int optInLipsPeriod,
                          int optInLipsShift,
                          MInteger outBegIdx,
                          MInteger outNBElement,
                          double outJaw[],
                          double outTeeth[],
                          double outLips[] )
   {
      int today;
      int i;
      int outIdx;
      int lookbackTotal;
      double medianPrice;
      double periodTotal;
      double jaw;
      double jawAlpha;
      double jawBeta;
      double teeth;
      double teethAlpha;
      double teethBeta;
      double lips;
      double lipsAlpha;
      double lipsBeta;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInJawPeriod == Integer.MIN_VALUE ) {
         optInJawPeriod = 13;
      } else if( optInJawPeriod < 1 || optInJawPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInJawShift == Integer.MIN_VALUE ) {
         optInJawShift = 8;
      } else if( optInJawShift < 0 || optInJawShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTeethPeriod == Integer.MIN_VALUE ) {
         optInTeethPeriod = 8;
      } else if( optInTeethPeriod < 1 || optInTeethPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTeethShift == Integer.MIN_VALUE ) {
         optInTeethShift = 5;
      } else if( optInTeethShift < 0 || optInTeethShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInLipsPeriod == Integer.MIN_VALUE ) {
         optInLipsPeriod = 5;
      } else if( optInLipsPeriod < 1 || optInLipsPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInLipsShift == Integer.MIN_VALUE ) {
         optInLipsShift = 3;
      } else if( optInLipsShift < 0 || optInLipsShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outJaw == outTeeth || outJaw == outLips || outTeeth == outLips ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      jawBeta = (double)(optInJawPeriod - 1) / (double)optInJawPeriod;
      jawAlpha = 1.0 - jawBeta;
      teethBeta = (double)(optInTeethPeriod - 1) / (double)optInTeethPeriod;
      teethAlpha = 1.0 - teethBeta;
      lipsBeta = (double)(optInLipsPeriod - 1) / (double)optInLipsPeriod;
      lipsAlpha = 1.0 - lipsBeta;
      today = startIdx - rmaLookback(optInJawPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInJawPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      jaw = periodTotal / optInJawPeriod;
      while( today <= startIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         jaw = Math.fma(jawBeta, jaw, jawAlpha * medianPrice);
         today += 1;
      }
      today = startIdx - rmaLookback(optInTeethPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInTeethPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      teeth = periodTotal / optInTeethPeriod;
      while( today <= startIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         teeth = Math.fma(teethBeta, teeth, teethAlpha * medianPrice);
         today += 1;
      }
      today = startIdx - rmaLookback(optInLipsPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInLipsPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      lips = periodTotal / optInLipsPeriod;
      while( today <= startIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         lips = Math.fma(lipsBeta, lips, lipsAlpha * medianPrice);
         today += 1;
      }
      outJaw[0] = jaw;
      outTeeth[0] = teeth;
      outLips[0] = lips;
      outIdx = 1;
      while( today <= endIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
         jaw = Math.fma(jawBeta, jaw, jawAlpha * medianPrice);
         teeth = Math.fma(teethBeta, teeth, teethAlpha * medianPrice);
         lips = Math.fma(lipsBeta, lips, lipsAlpha * medianPrice);
         outJaw[outIdx] = jaw;
         outTeeth[outIdx] = teeth;
         outLips[outIdx] = lips;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Bill Williams' Alligator (<i>Trading Chaos</i>, 1995): three smoothed
    * moving averages of the median price. The Jaw, Teeth and Lips are each
    * drawn a few bars ahead of the bar that computed it. When the three lines
    * are intertwined the alligator sleeps and the market has no trend; when
    * they fan out in order, Lips above Teeth above Jaw or the reverse, it is
    * feeding and a trend is under way. Price crossing back into the lines is
    * read as the trend tiring. The Alligator is a leg of Williams' Profitunity
    * system, alongside the Awesome Oscillator (<a
    * href="https://ta-lib.org/functions/ao">{@code AO}</a>) and the
    * Accelerator/Decelerator (<a
    * href="https://ta-lib.org/functions/ac">{@code AC}</a>).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/alligator">ta-lib.org/functions/alligator</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Each line is {@code TA_RMA} of {@code TA_MEDPRICE} over its own period. Williams draws the lines ahead of price; that is a display shift: {@code TA_ALLIGATOR_DisplayShift} reports each line's shift, and it changes nothing about the values, the lookback or the returned range. Every output is written at the bar that computed it, so the last {@code shift} values of a line are the part a chart draws past the last bar.</li>
    * <li>All three lines start at the bar of the longest period, and each shorter line seeds over the bars its own lookback reaches back from there, not at the first bar of the series. A chart that seeds every line at the first bar draws different short lines until the seed has decayed; setting the {@code RMA} unstable period closes the gap.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#alligatorLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInJawPeriod Number of bars in the jaw's smoothed moving average
    *        (default 13; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInJawShift Bars ahead of the computing bar at which a chart
    *        draws the jaw (default 8; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInTeethPeriod Number of bars in the teeth's smoothed moving
    *        average (default 8; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInTeethShift Bars ahead of the computing bar at which a chart
    *        draws the teeth (default 5; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInLipsPeriod Number of bars in the lips' smoothed moving average
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInLipsShift Bars ahead of the computing bar at which a chart
    *        draws the lips (default 3; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outJaw Jaw: the slowest line, drawn ahead by the jaw shift. Must
    *        hold at least {@code endIdx - max(startIdx, alligatorLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outTeeth Teeth: the middle line, drawn ahead by the teeth shift.
    *        Must hold at least
    *        {@code endIdx - max(startIdx, alligatorLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outLips Lips: the fastest line, drawn ahead by the lips shift. Must
    *        hold at least {@code endIdx - max(startIdx, alligatorLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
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
    * @see Core#rma
    * @see Core#medprice
    * @see Core#ao
    * @see Core#ac
    * @see Core#ichimoku
    */
   public OutRange alligator( int startIdx,
                              int endIdx,
                              double inHigh[],
                              double inLow[],
                              int optInJawPeriod,
                              int optInJawShift,
                              int optInTeethPeriod,
                              int optInTeethShift,
                              int optInLipsPeriod,
                              int optInLipsShift,
                              double outJaw[],
                              double outTeeth[],
                              double outLips[] )
   {
      requireIndexRange("ALLIGATOR", startIdx, endIdx);
      int guardStart = clampedStart("ALLIGATOR", startIdx, alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ALLIGATOR", "inHigh", inHigh, guardInLen);
      requireLength("ALLIGATOR", "inLow", inLow, guardInLen);
      requireLength("ALLIGATOR", "outJaw", outJaw, guardOutLen);
      requireLength("ALLIGATOR", "outTeeth", outTeeth, guardOutLen);
      requireLength("ALLIGATOR", "outLips", outLips, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = alligatorImpl(startIdx, endIdx, inHigh, inLow, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ALLIGATOR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Bill Williams' Alligator (<i>Trading Chaos</i>, 1995): three smoothed
    * moving averages of the median price. The Jaw, Teeth and Lips are each
    * drawn a few bars ahead of the bar that computed it. When the three lines
    * are intertwined the alligator sleeps and the market has no trend; when
    * they fan out in order, Lips above Teeth above Jaw or the reverse, it is
    * feeding and a trend is under way. Price crossing back into the lines is
    * read as the trend tiring. The Alligator is a leg of Williams' Profitunity
    * system, alongside the Awesome Oscillator (<a
    * href="https://ta-lib.org/functions/ao">{@code AO}</a>) and the
    * Accelerator/Decelerator (<a
    * href="https://ta-lib.org/functions/ac">{@code AC}</a>).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/alligator">ta-lib.org/functions/alligator</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Each line is {@code TA_RMA} of {@code TA_MEDPRICE} over its own period. Williams draws the lines ahead of price; that is a display shift: {@code TA_ALLIGATOR_DisplayShift} reports each line's shift, and it changes nothing about the values, the lookback or the returned range. Every output is written at the bar that computed it, so the last {@code shift} values of a line are the part a chart draws past the last bar.</li>
    * <li>All three lines start at the bar of the longest period, and each shorter line seeds over the bars its own lookback reaches back from there, not at the first bar of the series. A chart that seeds every line at the first bar draws different short lines until the seed has decayed; setting the {@code RMA} unstable period closes the gap.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#alligatorLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInJawPeriod Number of bars in the jaw's smoothed moving average
    *        (default 13; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInJawShift Bars ahead of the computing bar at which a chart
    *        draws the jaw (default 8; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInTeethPeriod Number of bars in the teeth's smoothed moving
    *        average (default 8; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInTeethShift Bars ahead of the computing bar at which a chart
    *        draws the teeth (default 5; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInLipsPeriod Number of bars in the lips' smoothed moving average
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInLipsShift Bars ahead of the computing bar at which a chart
    *        draws the lips (default 3; range 0..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outJaw Jaw: the slowest line, drawn ahead by the jaw shift. Must
    *        hold at least {@code endIdx - max(startIdx, alligatorLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outTeeth Teeth: the middle line, drawn ahead by the teeth shift.
    *        Must hold at least
    *        {@code endIdx - max(startIdx, alligatorLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outLips Lips: the fastest line, drawn ahead by the lips shift. Must
    *        hold at least {@code endIdx - max(startIdx, alligatorLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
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
    * @see Core#rma
    * @see Core#medprice
    * @see Core#ao
    * @see Core#ac
    * @see Core#ichimoku
    */
   public OutRange alligator( int startIdx,
                              int endIdx,
                              float inHigh[],
                              float inLow[],
                              int optInJawPeriod,
                              int optInJawShift,
                              int optInTeethPeriod,
                              int optInTeethShift,
                              int optInLipsPeriod,
                              int optInLipsShift,
                              double outJaw[],
                              double outTeeth[],
                              double outLips[] )
   {
      requireIndexRange("ALLIGATOR", startIdx, endIdx);
      int guardStart = clampedStart("ALLIGATOR", startIdx, alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ALLIGATOR", "inHigh", inHigh, guardInLen);
      requireLength("ALLIGATOR", "inLow", inLow, guardInLen);
      requireLength("ALLIGATOR", "outJaw", outJaw, guardOutLen);
      requireLength("ALLIGATOR", "outTeeth", outTeeth, guardOutLen);
      requireLength("ALLIGATOR", "outLips", outLips, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = alligatorImpl(startIdx, endIdx, inHigh, inLow, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ALLIGATOR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ALLIGATOR stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#alligator} over the same series.
    * Open with {@link Core#alligatorOpen}; there is no close — the handle is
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
   public static final class AlligatorStream {
      private Core core;
      private int optInJawPeriod;
      private int optInJawShift;
      private int optInTeethPeriod;
      private int optInTeethShift;
      private int optInLipsPeriod;
      private int optInLipsShift;
      private double jaw;
      private double jawAlpha;
      private double jawBeta;
      private double teeth;
      private double teethAlpha;
      private double teethBeta;
      private double lips;
      private double lipsAlpha;
      private double lipsBeta;
      private double cur_outJaw;
      private double cur_outTeeth;
      private double cur_outLips;
      private int outRangeBegIdx;
      private int outRangeCount;

      private AlligatorStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#alligator} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(AlligatorOut)} keeps answering the previous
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
            throw failure("ALLIGATOR advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private AlligatorStream( AlligatorStream other ) {
         this.core = other.core;
         this.optInJawPeriod = other.optInJawPeriod;
         this.optInJawShift = other.optInJawShift;
         this.optInTeethPeriod = other.optInTeethPeriod;
         this.optInTeethShift = other.optInTeethShift;
         this.optInLipsPeriod = other.optInLipsPeriod;
         this.optInLipsShift = other.optInLipsShift;
         this.jaw = other.jaw;
         this.jawAlpha = other.jawAlpha;
         this.jawBeta = other.jawBeta;
         this.teeth = other.teeth;
         this.teethAlpha = other.teethAlpha;
         this.teethBeta = other.teethBeta;
         this.lips = other.lips;
         this.lipsAlpha = other.lipsAlpha;
         this.lipsBeta = other.lipsBeta;
         this.cur_outJaw = other.cur_outJaw;
         this.cur_outTeeth = other.cur_outTeeth;
         this.cur_outLips = other.cur_outLips;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(AlligatorOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, AlligatorOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("ALLIGATOR update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("ALLIGATOR update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("ALLIGATOR update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         core.alligatorStepImpl(this, inHigh, inLow);
         this.outRangeCount++;
         out.jaw = this.cur_outJaw;
         out.teeth = this.cur_outTeeth;
         out.lips = this.cur_outLips;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, AlligatorOut out ) {
         requireArgument("ALLIGATOR peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("ALLIGATOR peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         AlligatorStream sp = this;
         double medianPrice;
         double cur_outJaw;
         double cur_outLips;
         double cur_outTeeth;
         double jaw = sp.jaw;
         double lips = sp.lips;
         double teeth = sp.teeth;
         medianPrice = (inHigh + inLow) / 2.0;
         jaw = Math.fma(sp.jawBeta, jaw, sp.jawAlpha * medianPrice);
         teeth = Math.fma(sp.teethBeta, teeth, sp.teethAlpha * medianPrice);
         lips = Math.fma(sp.lipsBeta, lips, sp.lipsAlpha * medianPrice);
         cur_outJaw = jaw;
         cur_outTeeth = teeth;
         cur_outLips = lips;
         out.jaw = cur_outJaw;
         out.teeth = cur_outTeeth;
         out.lips = cur_outLips;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( AlligatorOut out ) {
         requireArgument("ALLIGATOR value", "out", out);
         out.jaw = this.cur_outJaw;
         out.teeth = this.cur_outTeeth;
         out.lips = this.cur_outLips;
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
      public AlligatorStream clone() {
         return new AlligatorStream(this);
      }
   }

   /**
    * The outputs of one ALLIGATOR bar, written by the stream into an object the
    * CALLER owns. Allocate one and reuse it: {@code update}, {@code peek}
    * and {@code value} overwrite its fields, so the sink itself costs
    * nothing per bar.
    *
    * <p><b>Its contents are only valid until the next call that writes it.</b>
    * It is a mutable buffer, not a reading: a reference kept past that call,
    * or one put in a collection, sees the value change underneath it. Copy the
    * fields out if the reading has to outlive the call.
    *
    * <p>Deliberately no {@code equals} or {@code hashCode}: a mutable type
    * with value equality breaks the {@code HashMap}/{@code HashSet}
    * invariant the moment a reused instance becomes a key. Compare the fields.
    */
   public static final class AlligatorOut {
      /** Jaw: the slowest line, drawn ahead by the jaw shift. */
      public double jaw;
      /** Teeth: the middle line, drawn ahead by the teeth shift. */
      public double teeth;
      /** Lips: the fastest line, drawn ahead by the lips shift. */
      public double lips;
   }
   private void alligatorStepImpl( AlligatorStream sp, double inHigh, double inLow )
   {
      double medianPrice;
      medianPrice = (inHigh + inLow) / 2.0;
      sp.jaw = Math.fma(sp.jawBeta, sp.jaw, sp.jawAlpha * medianPrice);
      sp.teeth = Math.fma(sp.teethBeta, sp.teeth, sp.teethAlpha * medianPrice);
      sp.lips = Math.fma(sp.lipsBeta, sp.lips, sp.lipsAlpha * medianPrice);
      sp.cur_outJaw = sp.jaw;
      sp.cur_outTeeth = sp.teeth;
      sp.cur_outLips = sp.lips;
   }
   private RetCode alligatorOpenImpl( AlligatorStream sp, double inHigh[], double inLow[], int startIdx, int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, MInteger outBegIdx, MInteger outNBElement, double outJaw[], double outTeeth[], double outLips[], int outStride )
   {
      int today;
      int i;
      int outIdx;
      int lookbackTotal;
      double medianPrice = 0;
      double periodTotal;
      double jaw;
      double jawAlpha;
      double jawBeta;
      double teeth;
      double teethAlpha;
      double teethBeta;
      double lips;
      double lipsAlpha;
      double lipsBeta;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInJawPeriod == Integer.MIN_VALUE ) {
         optInJawPeriod = 13;
      } else if( optInJawPeriod < 1 || optInJawPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInJawShift == Integer.MIN_VALUE ) {
         optInJawShift = 8;
      } else if( optInJawShift < 0 || optInJawShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTeethPeriod == Integer.MIN_VALUE ) {
         optInTeethPeriod = 8;
      } else if( optInTeethPeriod < 1 || optInTeethPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTeethShift == Integer.MIN_VALUE ) {
         optInTeethShift = 5;
      } else if( optInTeethShift < 0 || optInTeethShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInLipsPeriod == Integer.MIN_VALUE ) {
         optInLipsPeriod = 5;
      } else if( optInLipsPeriod < 1 || optInLipsPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInLipsShift == Integer.MIN_VALUE ) {
         optInLipsShift = 3;
      } else if( optInLipsShift < 0 || optInLipsShift > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackTotal = alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Return before touching anything, so that an input which stops short of
       * endIdx is never read past its end.
       */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Each leg is exactly TA_RMA over the median price, bit for bit: keep
       * rma.c's weights, seed order and one-statement step. Each seeds at its OWN
       * lookback before startIdx, so no leg moves when another leg's period
       * changes. A caller who wants the short legs converged sets
       * TA_FUNC_UNST_RMA.
       */
      jawBeta = (double)(optInJawPeriod - 1) / (double)optInJawPeriod;
      jawAlpha = 1.0 - jawBeta;
      teethBeta = (double)(optInTeethPeriod - 1) / (double)optInTeethPeriod;
      teethAlpha = 1.0 - teethBeta;
      lipsBeta = (double)(optInLipsPeriod - 1) / (double)optInLipsPeriod;
      lipsAlpha = 1.0 - lipsBeta;
      today = startIdx - rmaLookback(optInJawPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInJawPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      jaw = periodTotal / optInJawPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         jaw = Math.fma(jawBeta, jaw, jawAlpha * medianPrice);
         today += 1;
      }
      today = startIdx - rmaLookback(optInTeethPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInTeethPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      teeth = periodTotal / optInTeethPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         teeth = Math.fma(teethBeta, teeth, teethAlpha * medianPrice);
         today += 1;
      }
      today = startIdx - rmaLookback(optInLipsPeriod);
      periodTotal = 0.0;
      for( i = 0; i < optInLipsPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      lips = periodTotal / optInLipsPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         lips = Math.fma(lipsBeta, lips, lipsAlpha * medianPrice);
         today += 1;
      }
      /* An output may be aliased onto inHigh or inLow: no store lands on a bar
       * still to be read.
       */
      outJaw[0 * outStride] = jaw;
      outTeeth[0 * outStride] = teeth;
      outLips[0 * outStride] = lips;
      outIdx = 1;
      while( today <= endIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
         jaw = Math.fma(jawBeta, jaw, jawAlpha * medianPrice);
         teeth = Math.fma(teethBeta, teeth, teethAlpha * medianPrice);
         lips = Math.fma(lipsBeta, lips, lipsAlpha * medianPrice);
         outJaw[outIdx * outStride] = jaw;
         outTeeth[outIdx * outStride] = teeth;
         outLips[outIdx * outStride] = lips;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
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
   /* alligatorOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   AlligatorStream alligatorOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, MInteger outBegIdx, MInteger outNBElement, double outJaw[], double outTeeth[], double outLips[] )
   {
      AlligatorStream sp = new AlligatorStream(this);
      RetCode retCode = alligatorOpenImpl(sp, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ALLIGATOR openAndFill", inHigh.length, startIdx, alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      }
      throw streamFailure("ALLIGATOR openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind alligatorOpen (composition seam). */
   AlligatorStream alligatorOpenInternal( double inHigh[], double inLow[], int startIdx, int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift )
   {
      AlligatorStream sp = new AlligatorStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outJaw = new double[1];
      double[] sink_outTeeth = new double[1];
      double[] sink_outLips = new double[1];
      RetCode retCode = alligatorOpenImpl(sp, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, sink_outJaw, sink_outTeeth, sink_outLips, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ALLIGATOR open", inHigh.length, startIdx, alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      }
      throw streamFailure("ALLIGATOR open", retCode);
   }
   /**
    * Open a live ALLIGATOR stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#alligator} at that bar.
    * <p>The history must hold at least {@code alligatorLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public AlligatorStream alligatorOpen( double inHigh[], double inLow[], int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift )
   {
      requireArgument("ALLIGATOR open", "inHigh", inHigh);
      requireHistory("ALLIGATOR open", inHigh.length);
      requireArgument("ALLIGATOR open", "inLow", inLow);
      requireHistoryLength("ALLIGATOR open", "inLow", inLow.length, inHigh.length);
      return alligatorOpenInternal(inHigh, inLow, 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
   }
   /**
    * {@link Core#alligatorOpen} that also fills the output array(s) bit-identically
    * to {@link Core#alligator} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link AlligatorStream#outRange()}.
    */
   public AlligatorStream alligatorOpenAndFill( double inHigh[], double inLow[], int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, double outJaw[], double outTeeth[], double outLips[] )
   {
      requireArgument("ALLIGATOR openAndFill", "inHigh", inHigh);
      requireHistory("ALLIGATOR openAndFill", inHigh.length);
      requireArgument("ALLIGATOR openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("ALLIGATOR openAndFill", inHigh.length, alligatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      requireHistoryLength("ALLIGATOR openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("ALLIGATOR openAndFill", "outJaw", outJaw, guardOutLen);
      requireLength("ALLIGATOR openAndFill", "outTeeth", outTeeth, guardOutLen);
      requireLength("ALLIGATOR openAndFill", "outLips", outLips, guardOutLen);
      if( outJaw == inHigh || outJaw == inLow || outJaw == outTeeth || outJaw == outLips || outTeeth == inHigh || outTeeth == inLow || outTeeth == outLips || outLips == inHigh || outLips == inLow ) {
         throw streamFailure("ALLIGATOR openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return alligatorOpenAndFillInternal(inHigh, inLow, 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips);
   }
