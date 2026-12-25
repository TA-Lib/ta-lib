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
 *  110726 MF,CC  First version (issue #583).
 *  122326 MF,CC  The four RMA advance in one pass, without scratch arrays.
 */

   /**
    * Number of leading input bars {@link Core#gator} consumes before it can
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
   public int gatorLookback( int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift )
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
      int backJaw;
      int backTeethUpper;
      int backTeethLower;
      int backLips;
      int lookback;
      int legLookback;
      /* Each histogram pairs its two lines as a chart draws them: the line drawn
       * further ahead is read back by the difference of the two shifts. Each term
       * is that leg's rma_lookback plus its read-back, so every leg inherits
       * TA_FUNC_UNST_RMA.
       */
      backJaw = 0;
      backTeethUpper = 0;
      if( optInJawShift > optInTeethShift ) {
         backJaw = optInJawShift - optInTeethShift;
      } else {
         backTeethUpper = optInTeethShift - optInJawShift;
      }
      backTeethLower = 0;
      backLips = 0;
      if( optInTeethShift > optInLipsShift ) {
         backTeethLower = optInTeethShift - optInLipsShift;
      } else {
         backLips = optInLipsShift - optInTeethShift;
      }
      lookback = rmaLookback(optInJawPeriod) + backJaw;
      legLookback = rmaLookback(optInTeethPeriod) + backTeethUpper;
      if( legLookback > lookback ) {
         lookback = legLookback;
      }
      legLookback = rmaLookback(optInTeethPeriod) + backTeethLower;
      if( legLookback > lookback ) {
         lookback = legLookback;
      }
      legLookback = rmaLookback(optInLipsPeriod) + backLips;
      if( legLookback > lookback ) {
         lookback = legLookback;
      }
      return lookback ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#gator}.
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
   public int gatorDisplayShift( int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, int outputIdx )
   {
      if( gatorLookback( optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift ) < 0 ) {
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
      if( outputIdx < 0 || outputIdx >= 2 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx == 0 ) {
         return (optInJawShift < optInTeethShift) ? optInJawShift : optInTeethShift ;
      }
      return (optInTeethShift < optInLipsShift) ? optInTeethShift : optInLipsShift ;

   }
   RetCode gatorImpl( int startIdx,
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
                      double outUpper[],
                      double outLower[] )
   {
      int today;
      int i;
      int outIdx;
      int lookbackTotal;
      int backUpper;
      int backLower;
      int lateUpperIdx;
      int lateLowerIdx;
      int lateUpperPeriod;
      int nowUpperPeriod;
      int lateLowerPeriod;
      int nowLowerPeriod;
      double medianPrice;
      double periodTotal;
      double lateUpper;
      double lateUpperAlpha;
      double lateUpperBeta;
      double nowUpper;
      double nowUpperAlpha;
      double nowUpperBeta;
      double lateLower;
      double lateLowerAlpha;
      double lateLowerBeta;
      double nowLower;
      double nowLowerAlpha;
      double nowLowerBeta;
      double spread;
      double negSpread;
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
      if( outUpper == outLower ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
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
      /* In each histogram one line is read back (late) and the other is read at
       * the output's own bar (now). Both outputs are symmetric in the two.
       */
      if( optInJawShift > optInTeethShift ) {
         backUpper = optInJawShift - optInTeethShift;
         lateUpperPeriod = optInJawPeriod;
         nowUpperPeriod = optInTeethPeriod;
      } else {
         backUpper = optInTeethShift - optInJawShift;
         lateUpperPeriod = optInTeethPeriod;
         nowUpperPeriod = optInJawPeriod;
      }
      if( optInTeethShift > optInLipsShift ) {
         backLower = optInTeethShift - optInLipsShift;
         lateLowerPeriod = optInTeethPeriod;
         nowLowerPeriod = optInLipsPeriod;
      } else {
         backLower = optInLipsShift - optInTeethShift;
         lateLowerPeriod = optInLipsPeriod;
         nowLowerPeriod = optInTeethPeriod;
      }
      /* Each line is exactly TA_RMA over the median price, bit for bit: keep
       * rma.c's weights, seed order and one-statement step. Each seeds at its own
       * lookback before the first bar it is read at, so from a given first output
       * bar neither histogram depends on the line it does not read; the teeth is
       * therefore advanced once per histogram.
       */
      lateUpperBeta = (double)(lateUpperPeriod - 1) / (double)lateUpperPeriod;
      lateUpperAlpha = 1.0 - lateUpperBeta;
      nowUpperBeta = (double)(nowUpperPeriod - 1) / (double)nowUpperPeriod;
      nowUpperAlpha = 1.0 - nowUpperBeta;
      lateLowerBeta = (double)(lateLowerPeriod - 1) / (double)lateLowerPeriod;
      lateLowerAlpha = 1.0 - lateLowerBeta;
      nowLowerBeta = (double)(nowLowerPeriod - 1) / (double)nowLowerPeriod;
      nowLowerAlpha = 1.0 - nowLowerBeta;
      lateUpperIdx = startIdx - backUpper;
      lateLowerIdx = startIdx - backLower;
      today = rmaLookback(lateUpperPeriod);
      today = lateUpperIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < lateUpperPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      lateUpper = periodTotal / lateUpperPeriod;
      while( today <= lateUpperIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         lateUpper = Math.fma(lateUpperBeta, lateUpper, lateUpperAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(nowUpperPeriod);
      today = startIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < nowUpperPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      nowUpper = periodTotal / nowUpperPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         nowUpper = Math.fma(nowUpperBeta, nowUpper, nowUpperAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(lateLowerPeriod);
      today = lateLowerIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < lateLowerPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      lateLower = periodTotal / lateLowerPeriod;
      while( today <= lateLowerIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         lateLower = Math.fma(lateLowerBeta, lateLower, lateLowerAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(nowLowerPeriod);
      today = startIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < nowLowerPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      nowLower = periodTotal / nowLowerPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         nowLower = Math.fma(nowLowerBeta, nowLower, nowLowerAlpha * medianPrice);
         today += 1;
      }
      /* An output may be aliased onto inHigh or inLow: no store lands on a bar
       * still to be read. A zero spread must come out +0.0. Keep the select: gcc
       * folds the literal 0.0 - fabs(x) into -fabs(x), which is -0.0 there. The
       * smaller of the two differences is a single min; choosing which one to
       * compute is a branch.
       */
      outUpper[0] = Math.abs(lateUpper - nowUpper);
      spread = lateLower - nowLower;
      negSpread = nowLower - lateLower;
      outLower[0] = (spread < negSpread) ? spread : negSpread;
      outIdx = 1;
      lateUpperIdx += 1;
      lateLowerIdx += 1;
      while( today <= endIdx ) {
         medianPrice = (inHigh[lateUpperIdx] + inLow[lateUpperIdx]) / 2.0;
         lateUpper = Math.fma(lateUpperBeta, lateUpper, lateUpperAlpha * medianPrice);
         lateUpperIdx += 1;
         medianPrice = (inHigh[lateLowerIdx] + inLow[lateLowerIdx]) / 2.0;
         lateLower = Math.fma(lateLowerBeta, lateLower, lateLowerAlpha * medianPrice);
         lateLowerIdx += 1;
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         nowUpper = Math.fma(nowUpperBeta, nowUpper, nowUpperAlpha * medianPrice);
         nowLower = Math.fma(nowLowerBeta, nowLower, nowLowerAlpha * medianPrice);
         today += 1;
         outUpper[outIdx] = Math.abs(lateUpper - nowUpper);
         spread = lateLower - nowLower;
         negSpread = nowLower - lateLower;
         outLower[outIdx] = (spread < negSpread) ? spread : negSpread;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode gatorImpl( int startIdx,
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
                      double outUpper[],
                      double outLower[] )
   {
      int today;
      int i;
      int outIdx;
      int lookbackTotal;
      int backUpper;
      int backLower;
      int lateUpperIdx;
      int lateLowerIdx;
      int lateUpperPeriod;
      int nowUpperPeriod;
      int lateLowerPeriod;
      int nowLowerPeriod;
      double medianPrice;
      double periodTotal;
      double lateUpper;
      double lateUpperAlpha;
      double lateUpperBeta;
      double nowUpper;
      double nowUpperAlpha;
      double nowUpperBeta;
      double lateLower;
      double lateLowerAlpha;
      double lateLowerBeta;
      double nowLower;
      double nowLowerAlpha;
      double nowLowerBeta;
      double spread;
      double negSpread;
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
      if( outUpper == outLower ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInJawShift > optInTeethShift ) {
         backUpper = optInJawShift - optInTeethShift;
         lateUpperPeriod = optInJawPeriod;
         nowUpperPeriod = optInTeethPeriod;
      } else {
         backUpper = optInTeethShift - optInJawShift;
         lateUpperPeriod = optInTeethPeriod;
         nowUpperPeriod = optInJawPeriod;
      }
      if( optInTeethShift > optInLipsShift ) {
         backLower = optInTeethShift - optInLipsShift;
         lateLowerPeriod = optInTeethPeriod;
         nowLowerPeriod = optInLipsPeriod;
      } else {
         backLower = optInLipsShift - optInTeethShift;
         lateLowerPeriod = optInLipsPeriod;
         nowLowerPeriod = optInTeethPeriod;
      }
      lateUpperBeta = (double)(lateUpperPeriod - 1) / (double)lateUpperPeriod;
      lateUpperAlpha = 1.0 - lateUpperBeta;
      nowUpperBeta = (double)(nowUpperPeriod - 1) / (double)nowUpperPeriod;
      nowUpperAlpha = 1.0 - nowUpperBeta;
      lateLowerBeta = (double)(lateLowerPeriod - 1) / (double)lateLowerPeriod;
      lateLowerAlpha = 1.0 - lateLowerBeta;
      nowLowerBeta = (double)(nowLowerPeriod - 1) / (double)nowLowerPeriod;
      nowLowerAlpha = 1.0 - nowLowerBeta;
      lateUpperIdx = startIdx - backUpper;
      lateLowerIdx = startIdx - backLower;
      today = rmaLookback(lateUpperPeriod);
      today = lateUpperIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < lateUpperPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      lateUpper = periodTotal / lateUpperPeriod;
      while( today <= lateUpperIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         lateUpper = Math.fma(lateUpperBeta, lateUpper, lateUpperAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(nowUpperPeriod);
      today = startIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < nowUpperPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      nowUpper = periodTotal / nowUpperPeriod;
      while( today <= startIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         nowUpper = Math.fma(nowUpperBeta, nowUpper, nowUpperAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(lateLowerPeriod);
      today = lateLowerIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < lateLowerPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      lateLower = periodTotal / lateLowerPeriod;
      while( today <= lateLowerIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         lateLower = Math.fma(lateLowerBeta, lateLower, lateLowerAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(nowLowerPeriod);
      today = startIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < nowLowerPeriod; i += 1 ) {
         periodTotal += ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         today += 1;
      }
      nowLower = periodTotal / nowLowerPeriod;
      while( today <= startIdx ) {
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         nowLower = Math.fma(nowLowerBeta, nowLower, nowLowerAlpha * medianPrice);
         today += 1;
      }
      outUpper[0] = Math.abs(lateUpper - nowUpper);
      spread = lateLower - nowLower;
      negSpread = nowLower - lateLower;
      outLower[0] = (spread < negSpread) ? spread : negSpread;
      outIdx = 1;
      lateUpperIdx += 1;
      lateLowerIdx += 1;
      while( today <= endIdx ) {
         medianPrice = ((double)inHigh[lateUpperIdx] + (double)inLow[lateUpperIdx]) / 2.0;
         lateUpper = Math.fma(lateUpperBeta, lateUpper, lateUpperAlpha * medianPrice);
         lateUpperIdx += 1;
         medianPrice = ((double)inHigh[lateLowerIdx] + (double)inLow[lateLowerIdx]) / 2.0;
         lateLower = Math.fma(lateLowerBeta, lateLower, lateLowerAlpha * medianPrice);
         lateLowerIdx += 1;
         medianPrice = ((double)inHigh[today] + (double)inLow[today]) / 2.0;
         nowUpper = Math.fma(nowUpperBeta, nowUpper, nowUpperAlpha * medianPrice);
         nowLower = Math.fma(nowLowerBeta, nowLower, nowLowerAlpha * medianPrice);
         today += 1;
         outUpper[outIdx] = Math.abs(lateUpper - nowUpper);
         spread = lateLower - nowLower;
         negSpread = nowLower - lateLower;
         outLower[outIdx] = (spread < negSpread) ? spread : negSpread;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Bill Williams' Gator Oscillator: how far apart the three Alligator lines
    * are, as two histograms. The upper bars are the gap between Jaw and Teeth,
    * the lower bars the gap between Teeth and Lips drawn below zero. Both
    * growing is the alligator eating, a trend under way; both shrinking toward
    * zero is it falling asleep, the lines converging in a range. One side
    * growing while the other shrinks is it waking or sated, the turn from one
    * state into the other. It is read under the Alligator (<a
    * href="https://ta-lib.org/functions/alligator">{@code ALLIGATOR}</a>), the
    * Profitunity leg it measures.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/gator">ta-lib.org/functions/gator</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Each line is drawn ahead by its own shift, so the line drawn further ahead is read back by the difference of the two shifts. {@code TA_GATOR_DisplayShift} reports where a chart draws each histogram, the smaller of its two lines' shifts; it changes nothing about the values or the returned range.</li>
    * <li>Each histogram computes its own lines, each seeded over the bars its own lookback reaches back, so the Teeth an output reads can differ from the {@code TA_ALLIGATOR} Teeth by the seed until it has decayed; setting the {@code RMA} unstable period closes the gap.</li>
    * <li>A zero Lower is {@code +0.0}.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#gatorLookback} is a <b>success with no values</b>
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
    * @param outUpper Gap between the Jaw and the Teeth, zero or above. Must
    *        hold at least {@code endIdx - max(startIdx, gatorLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outLower Gap between the Teeth and the Lips, zero or below. Must
    *        hold at least {@code endIdx - max(startIdx, gatorLookback(...)) + 1}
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
    * @see Core#alligator
    * @see Core#ao
    * @see Core#ac
    * @see Core#rma
    */
   public OutRange gator( int startIdx,
                          int endIdx,
                          double inHigh[],
                          double inLow[],
                          int optInJawPeriod,
                          int optInJawShift,
                          int optInTeethPeriod,
                          int optInTeethShift,
                          int optInLipsPeriod,
                          int optInLipsShift,
                          double outUpper[],
                          double outLower[] )
   {
      requireIndexRange("GATOR", startIdx, endIdx);
      int guardStart = clampedStart("GATOR", startIdx, gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("GATOR", "inHigh", inHigh, guardInLen);
      requireLength("GATOR", "inLow", inLow, guardInLen);
      requireLength("GATOR", "outUpper", outUpper, guardOutLen);
      requireLength("GATOR", "outLower", outLower, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = gatorImpl(startIdx, endIdx, inHigh, inLow, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("GATOR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Bill Williams' Gator Oscillator: how far apart the three Alligator lines
    * are, as two histograms. The upper bars are the gap between Jaw and Teeth,
    * the lower bars the gap between Teeth and Lips drawn below zero. Both
    * growing is the alligator eating, a trend under way; both shrinking toward
    * zero is it falling asleep, the lines converging in a range. One side
    * growing while the other shrinks is it waking or sated, the turn from one
    * state into the other. It is read under the Alligator (<a
    * href="https://ta-lib.org/functions/alligator">{@code ALLIGATOR}</a>), the
    * Profitunity leg it measures.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/gator">ta-lib.org/functions/gator</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Each line is drawn ahead by its own shift, so the line drawn further ahead is read back by the difference of the two shifts. {@code TA_GATOR_DisplayShift} reports where a chart draws each histogram, the smaller of its two lines' shifts; it changes nothing about the values or the returned range.</li>
    * <li>Each histogram computes its own lines, each seeded over the bars its own lookback reaches back, so the Teeth an output reads can differ from the {@code TA_ALLIGATOR} Teeth by the seed until it has decayed; setting the {@code RMA} unstable period closes the gap.</li>
    * <li>A zero Lower is {@code +0.0}.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#gatorLookback} is a <b>success with no values</b>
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
    * @param outUpper Gap between the Jaw and the Teeth, zero or above. Must
    *        hold at least {@code endIdx - max(startIdx, gatorLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outLower Gap between the Teeth and the Lips, zero or below. Must
    *        hold at least {@code endIdx - max(startIdx, gatorLookback(...)) + 1}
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
    * @see Core#alligator
    * @see Core#ao
    * @see Core#ac
    * @see Core#rma
    */
   public OutRange gator( int startIdx,
                          int endIdx,
                          float inHigh[],
                          float inLow[],
                          int optInJawPeriod,
                          int optInJawShift,
                          int optInTeethPeriod,
                          int optInTeethShift,
                          int optInLipsPeriod,
                          int optInLipsShift,
                          double outUpper[],
                          double outLower[] )
   {
      requireIndexRange("GATOR", startIdx, endIdx);
      int guardStart = clampedStart("GATOR", startIdx, gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("GATOR", "inHigh", inHigh, guardInLen);
      requireLength("GATOR", "inLow", inLow, guardInLen);
      requireLength("GATOR", "outUpper", outUpper, guardOutLen);
      requireLength("GATOR", "outLower", outLower, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = gatorImpl(startIdx, endIdx, inHigh, inLow, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("GATOR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live GATOR stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#gator} over the same series.
    * Open with {@link Core#gatorOpen}; there is no close — the handle is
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
   public static final class GatorStream {
      private Core core;
      private int optInJawPeriod;
      private int optInJawShift;
      private int optInTeethPeriod;
      private int optInTeethShift;
      private int optInLipsPeriod;
      private int optInLipsShift;
      private double lateUpper;
      private double lateUpperAlpha;
      private double lateUpperBeta;
      private double nowUpper;
      private double nowUpperAlpha;
      private double nowUpperBeta;
      private double lateLower;
      private double lateLowerAlpha;
      private double lateLowerBeta;
      private double nowLower;
      private double nowLowerAlpha;
      private double nowLowerBeta;
      private int ringPos_lateLowerIdx;
      private int ringCap_lateLowerIdx;
      private double[] ring_lateLowerIdx_derived;
      private int ringPos_lateUpperIdx;
      private int ringCap_lateUpperIdx;
      private double[] ring_lateUpperIdx_derived;
      private double cur_outUpper;
      private double cur_outLower;
      private int outRangeBegIdx;
      private int outRangeCount;

      private GatorStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#gator} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(GatorOut)} keeps answering the previous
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
            throw failure("GATOR advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private GatorStream( GatorStream other ) {
         this.core = other.core;
         this.optInJawPeriod = other.optInJawPeriod;
         this.optInJawShift = other.optInJawShift;
         this.optInTeethPeriod = other.optInTeethPeriod;
         this.optInTeethShift = other.optInTeethShift;
         this.optInLipsPeriod = other.optInLipsPeriod;
         this.optInLipsShift = other.optInLipsShift;
         this.lateUpper = other.lateUpper;
         this.lateUpperAlpha = other.lateUpperAlpha;
         this.lateUpperBeta = other.lateUpperBeta;
         this.nowUpper = other.nowUpper;
         this.nowUpperAlpha = other.nowUpperAlpha;
         this.nowUpperBeta = other.nowUpperBeta;
         this.lateLower = other.lateLower;
         this.lateLowerAlpha = other.lateLowerAlpha;
         this.lateLowerBeta = other.lateLowerBeta;
         this.nowLower = other.nowLower;
         this.nowLowerAlpha = other.nowLowerAlpha;
         this.nowLowerBeta = other.nowLowerBeta;
         this.ringPos_lateLowerIdx = other.ringPos_lateLowerIdx;
         this.ringCap_lateLowerIdx = other.ringCap_lateLowerIdx;
         this.ring_lateLowerIdx_derived = other.ring_lateLowerIdx_derived.clone();
         this.ringPos_lateUpperIdx = other.ringPos_lateUpperIdx;
         this.ringCap_lateUpperIdx = other.ringCap_lateUpperIdx;
         this.ring_lateUpperIdx_derived = other.ring_lateUpperIdx_derived.clone();
         this.cur_outUpper = other.cur_outUpper;
         this.cur_outLower = other.cur_outLower;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(GatorOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, GatorOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("GATOR update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("GATOR update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("GATOR update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         core.gatorStepImpl(this, inHigh, inLow);
         this.outRangeCount++;
         out.upper = this.cur_outUpper;
         out.lower = this.cur_outLower;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, GatorOut out ) {
         requireArgument("GATOR peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("GATOR peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         GatorStream sp = this;
         double medianPrice;
         double spread;
         double negSpread;
         double cur_outLower;
         double cur_outUpper;
         double lateLower = sp.lateLower;
         double lateUpper = sp.lateUpper;
         double nowLower = sp.nowLower;
         double nowUpper = sp.nowUpper;
         int pkSlot0 = -1;
         double pkVal0 = 0.0;
         int pkSlot1 = -1;
         double pkVal1 = 0.0;
         if( sp.ringCap_lateLowerIdx == 0 ) {
            pkSlot0 = 0;
            pkVal0 = (inHigh + inLow) / 2.0;
         }
         if( sp.ringCap_lateUpperIdx == 0 ) {
            pkSlot1 = 0;
            pkVal1 = (inHigh + inLow) / 2.0;
         }
         medianPrice = (sp.ringPos_lateUpperIdx != pkSlot1) ? sp.ring_lateUpperIdx_derived[sp.ringPos_lateUpperIdx] : pkVal1;
         lateUpper = Math.fma(sp.lateUpperBeta, lateUpper, sp.lateUpperAlpha * medianPrice);
         medianPrice = (sp.ringPos_lateLowerIdx != pkSlot0) ? sp.ring_lateLowerIdx_derived[sp.ringPos_lateLowerIdx] : pkVal0;
         lateLower = Math.fma(sp.lateLowerBeta, lateLower, sp.lateLowerAlpha * medianPrice);
         medianPrice = (inHigh + inLow) / 2.0;
         nowUpper = Math.fma(sp.nowUpperBeta, nowUpper, sp.nowUpperAlpha * medianPrice);
         nowLower = Math.fma(sp.nowLowerBeta, nowLower, sp.nowLowerAlpha * medianPrice);
         cur_outUpper = Math.abs(lateUpper - nowUpper);
         spread = lateLower - nowLower;
         negSpread = nowLower - lateLower;
         cur_outLower = (spread < negSpread) ? spread : negSpread;
         out.upper = cur_outUpper;
         out.lower = cur_outLower;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( GatorOut out ) {
         requireArgument("GATOR value", "out", out);
         out.upper = this.cur_outUpper;
         out.lower = this.cur_outLower;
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
      public GatorStream clone() {
         return new GatorStream(this);
      }
   }

   /**
    * The outputs of one GATOR bar, written by the stream into an object the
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
   public static final class GatorOut {
      /** Gap between the Jaw and the Teeth, zero or above. */
      public double upper;
      /** Gap between the Teeth and the Lips, zero or below. */
      public double lower;
   }
   private void gatorStepImpl( GatorStream sp, double inHigh, double inLow )
   {
      double medianPrice;
      double spread;
      double negSpread;
      int ringPosL_lateLowerIdx;
      int ringPosL_lateUpperIdx;
      if( sp.ringCap_lateLowerIdx == 0 ) {
         sp.ring_lateLowerIdx_derived[0] = (inHigh + inLow) / 2.0;
      }
      if( sp.ringCap_lateUpperIdx == 0 ) {
         sp.ring_lateUpperIdx_derived[0] = (inHigh + inLow) / 2.0;
      }
      medianPrice = sp.ring_lateUpperIdx_derived[sp.ringPos_lateUpperIdx];
      sp.lateUpper = Math.fma(sp.lateUpperBeta, sp.lateUpper, sp.lateUpperAlpha * medianPrice);
      medianPrice = sp.ring_lateLowerIdx_derived[sp.ringPos_lateLowerIdx];
      sp.lateLower = Math.fma(sp.lateLowerBeta, sp.lateLower, sp.lateLowerAlpha * medianPrice);
      medianPrice = (inHigh + inLow) / 2.0;
      sp.nowUpper = Math.fma(sp.nowUpperBeta, sp.nowUpper, sp.nowUpperAlpha * medianPrice);
      sp.nowLower = Math.fma(sp.nowLowerBeta, sp.nowLower, sp.nowLowerAlpha * medianPrice);
      sp.cur_outUpper = Math.abs(sp.lateUpper - sp.nowUpper);
      spread = sp.lateLower - sp.nowLower;
      negSpread = sp.nowLower - sp.lateLower;
      sp.cur_outLower = (spread < negSpread) ? spread : negSpread;
      ringPosL_lateLowerIdx = sp.ringPos_lateLowerIdx;
      sp.ring_lateLowerIdx_derived[ringPosL_lateLowerIdx] = medianPrice;
      ringPosL_lateLowerIdx = ringPosL_lateLowerIdx + 1;
      ringPosL_lateLowerIdx = ringPosL_lateLowerIdx & (ringPosL_lateLowerIdx - sp.ringCap_lateLowerIdx >> 31);
      sp.ringPos_lateLowerIdx = ringPosL_lateLowerIdx;
      ringPosL_lateUpperIdx = sp.ringPos_lateUpperIdx;
      sp.ring_lateUpperIdx_derived[ringPosL_lateUpperIdx] = medianPrice;
      ringPosL_lateUpperIdx = ringPosL_lateUpperIdx + 1;
      ringPosL_lateUpperIdx = ringPosL_lateUpperIdx & (ringPosL_lateUpperIdx - sp.ringCap_lateUpperIdx >> 31);
      sp.ringPos_lateUpperIdx = ringPosL_lateUpperIdx;
   }
   private RetCode gatorOpenImpl( GatorStream sp, double inHigh[], double inLow[], int startIdx, int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, MInteger outBegIdx, MInteger outNBElement, double outUpper[], double outLower[], int outStride )
   {
      int today;
      int i;
      int outIdx;
      int lookbackTotal;
      int backUpper;
      int backLower;
      int lateUpperIdx;
      int lateLowerIdx;
      int lateUpperPeriod;
      int nowUpperPeriod;
      int lateLowerPeriod;
      int nowLowerPeriod;
      double medianPrice = 0;
      double periodTotal;
      double lateUpper;
      double lateUpperAlpha;
      double lateUpperBeta;
      double nowUpper;
      double nowUpperAlpha;
      double nowUpperBeta;
      double lateLower;
      double lateLowerAlpha;
      double lateLowerBeta;
      double nowLower;
      double nowLowerAlpha;
      double nowLowerBeta;
      double spread;
      double negSpread;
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
      lookbackTotal = gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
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
      /* In each histogram one line is read back (late) and the other is read at
       * the output's own bar (now). Both outputs are symmetric in the two.
       */
      if( optInJawShift > optInTeethShift ) {
         backUpper = optInJawShift - optInTeethShift;
         lateUpperPeriod = optInJawPeriod;
         nowUpperPeriod = optInTeethPeriod;
      } else {
         backUpper = optInTeethShift - optInJawShift;
         lateUpperPeriod = optInTeethPeriod;
         nowUpperPeriod = optInJawPeriod;
      }
      if( optInTeethShift > optInLipsShift ) {
         backLower = optInTeethShift - optInLipsShift;
         lateLowerPeriod = optInTeethPeriod;
         nowLowerPeriod = optInLipsPeriod;
      } else {
         backLower = optInLipsShift - optInTeethShift;
         lateLowerPeriod = optInLipsPeriod;
         nowLowerPeriod = optInTeethPeriod;
      }
      /* Each line is exactly TA_RMA over the median price, bit for bit: keep
       * rma.c's weights, seed order and one-statement step. Each seeds at its own
       * lookback before the first bar it is read at, so from a given first output
       * bar neither histogram depends on the line it does not read; the teeth is
       * therefore advanced once per histogram.
       */
      lateUpperBeta = (double)(lateUpperPeriod - 1) / (double)lateUpperPeriod;
      lateUpperAlpha = 1.0 - lateUpperBeta;
      nowUpperBeta = (double)(nowUpperPeriod - 1) / (double)nowUpperPeriod;
      nowUpperAlpha = 1.0 - nowUpperBeta;
      lateLowerBeta = (double)(lateLowerPeriod - 1) / (double)lateLowerPeriod;
      lateLowerAlpha = 1.0 - lateLowerBeta;
      nowLowerBeta = (double)(nowLowerPeriod - 1) / (double)nowLowerPeriod;
      nowLowerAlpha = 1.0 - nowLowerBeta;
      lateUpperIdx = startIdx - backUpper;
      lateLowerIdx = startIdx - backLower;
      today = rmaLookback(lateUpperPeriod);
      today = lateUpperIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < lateUpperPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      lateUpper = periodTotal / lateUpperPeriod;
      while( today <= lateUpperIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         lateUpper = Math.fma(lateUpperBeta, lateUpper, lateUpperAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(nowUpperPeriod);
      today = startIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < nowUpperPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      nowUpper = periodTotal / nowUpperPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         nowUpper = Math.fma(nowUpperBeta, nowUpper, nowUpperAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(lateLowerPeriod);
      today = lateLowerIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < lateLowerPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      lateLower = periodTotal / lateLowerPeriod;
      while( today <= lateLowerIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         lateLower = Math.fma(lateLowerBeta, lateLower, lateLowerAlpha * medianPrice);
         today += 1;
      }
      today = rmaLookback(nowLowerPeriod);
      today = startIdx - today;
      periodTotal = 0.0;
      for( i = 0; i < nowLowerPeriod; i += 1 ) {
         periodTotal += (inHigh[today] + inLow[today]) / 2.0;
         today += 1;
      }
      nowLower = periodTotal / nowLowerPeriod;
      while( today <= startIdx ) {
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         nowLower = Math.fma(nowLowerBeta, nowLower, nowLowerAlpha * medianPrice);
         today += 1;
      }
      /* An output may be aliased onto inHigh or inLow: no store lands on a bar
       * still to be read. A zero spread must come out +0.0. Keep the select: gcc
       * folds the literal 0.0 - fabs(x) into -fabs(x), which is -0.0 there. The
       * smaller of the two differences is a single min; choosing which one to
       * compute is a branch.
       */
      outUpper[0 * outStride] = Math.abs(lateUpper - nowUpper);
      spread = lateLower - nowLower;
      negSpread = nowLower - lateLower;
      outLower[0 * outStride] = (spread < negSpread) ? spread : negSpread;
      outIdx = 1;
      lateUpperIdx += 1;
      lateLowerIdx += 1;
      while( today <= endIdx ) {
         medianPrice = (inHigh[lateUpperIdx] + inLow[lateUpperIdx]) / 2.0;
         lateUpper = Math.fma(lateUpperBeta, lateUpper, lateUpperAlpha * medianPrice);
         lateUpperIdx += 1;
         medianPrice = (inHigh[lateLowerIdx] + inLow[lateLowerIdx]) / 2.0;
         lateLower = Math.fma(lateLowerBeta, lateLower, lateLowerAlpha * medianPrice);
         lateLowerIdx += 1;
         medianPrice = (inHigh[today] + inLow[today]) / 2.0;
         nowUpper = Math.fma(nowUpperBeta, nowUpper, nowUpperAlpha * medianPrice);
         nowLower = Math.fma(nowLowerBeta, nowLower, nowLowerAlpha * medianPrice);
         today += 1;
         outUpper[outIdx * outStride] = Math.abs(lateUpper - nowUpper);
         spread = lateLower - nowLower;
         negSpread = nowLower - lateLower;
         outLower[outIdx * outStride] = (spread < negSpread) ? spread : negSpread;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_lateLowerIdx = today - lateLowerIdx;
      if( cap_lateLowerIdx < 0 || cap_lateLowerIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_lateLowerIdx = (cap_lateLowerIdx > 0)? cap_lateLowerIdx : 1;
      double[] capRing_lateLowerIdx_derived = new double[allocN_lateLowerIdx];
      for( int fillJ = historyLen - cap_lateLowerIdx; fillJ < historyLen; fillJ++ ) {
         capRing_lateLowerIdx_derived[fillJ - (historyLen - cap_lateLowerIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
      }
      int cap_lateUpperIdx = today - lateUpperIdx;
      if( cap_lateUpperIdx < 0 || cap_lateUpperIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_lateUpperIdx = (cap_lateUpperIdx > 0)? cap_lateUpperIdx : 1;
      double[] capRing_lateUpperIdx_derived = new double[allocN_lateUpperIdx];
      for( int fillJ = historyLen - cap_lateUpperIdx; fillJ < historyLen; fillJ++ ) {
         capRing_lateUpperIdx_derived[fillJ - (historyLen - cap_lateUpperIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
      }
      sp.optInJawPeriod = optInJawPeriod;
      sp.optInJawShift = optInJawShift;
      sp.optInTeethPeriod = optInTeethPeriod;
      sp.optInTeethShift = optInTeethShift;
      sp.optInLipsPeriod = optInLipsPeriod;
      sp.optInLipsShift = optInLipsShift;
      sp.lateUpper = lateUpper;
      sp.lateUpperAlpha = lateUpperAlpha;
      sp.lateUpperBeta = lateUpperBeta;
      sp.nowUpper = nowUpper;
      sp.nowUpperAlpha = nowUpperAlpha;
      sp.nowUpperBeta = nowUpperBeta;
      sp.lateLower = lateLower;
      sp.lateLowerAlpha = lateLowerAlpha;
      sp.lateLowerBeta = lateLowerBeta;
      sp.nowLower = nowLower;
      sp.nowLowerAlpha = nowLowerAlpha;
      sp.nowLowerBeta = nowLowerBeta;
      sp.ringPos_lateLowerIdx = 0;
      sp.ringCap_lateLowerIdx = cap_lateLowerIdx;
      sp.ring_lateLowerIdx_derived = capRing_lateLowerIdx_derived;
      sp.ringPos_lateUpperIdx = 0;
      sp.ringCap_lateUpperIdx = cap_lateUpperIdx;
      sp.ring_lateUpperIdx_derived = capRing_lateUpperIdx_derived;
      sp.cur_outUpper = outUpper[(outNBElement.value - 1) * outStride];
      sp.cur_outLower = outLower[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* gatorOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   GatorStream gatorOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, MInteger outBegIdx, MInteger outNBElement, double outUpper[], double outLower[] )
   {
      GatorStream sp = new GatorStream(this);
      RetCode retCode = gatorOpenImpl(sp, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("GATOR openAndFill", inHigh.length, startIdx, gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      }
      throw streamFailure("GATOR openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind gatorOpen (composition seam). */
   GatorStream gatorOpenInternal( double inHigh[], double inLow[], int startIdx, int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift )
   {
      GatorStream sp = new GatorStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outUpper = new double[1];
      double[] sink_outLower = new double[1];
      RetCode retCode = gatorOpenImpl(sp, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, sink_outUpper, sink_outLower, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("GATOR open", inHigh.length, startIdx, gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      }
      throw streamFailure("GATOR open", retCode);
   }
   /**
    * Open a live GATOR stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#gator} at that bar.
    * <p>The history must hold at least {@code gatorLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public GatorStream gatorOpen( double inHigh[], double inLow[], int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift )
   {
      requireArgument("GATOR open", "inHigh", inHigh);
      requireHistory("GATOR open", inHigh.length);
      requireArgument("GATOR open", "inLow", inLow);
      requireHistoryLength("GATOR open", "inLow", inLow.length, inHigh.length);
      return gatorOpenInternal(inHigh, inLow, 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
   }
   /**
    * {@link Core#gatorOpen} that also fills the output array(s) bit-identically
    * to {@link Core#gator} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link GatorStream#outRange()}.
    */
   public GatorStream gatorOpenAndFill( double inHigh[], double inLow[], int optInJawPeriod, int optInJawShift, int optInTeethPeriod, int optInTeethShift, int optInLipsPeriod, int optInLipsShift, double outUpper[], double outLower[] )
   {
      requireArgument("GATOR openAndFill", "inHigh", inHigh);
      requireHistory("GATOR openAndFill", inHigh.length);
      requireArgument("GATOR openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("GATOR openAndFill", inHigh.length, gatorLookback(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift));
      requireHistoryLength("GATOR openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("GATOR openAndFill", "outUpper", outUpper, guardOutLen);
      requireLength("GATOR openAndFill", "outLower", outLower, guardOutLen);
      if( outUpper == inHigh || outUpper == inLow || outUpper == outLower || outLower == inHigh || outLower == inLow ) {
         throw streamFailure("GATOR openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return gatorOpenAndFillInternal(inHigh, inLow, 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower);
   }
