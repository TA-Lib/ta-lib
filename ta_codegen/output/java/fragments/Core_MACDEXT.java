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
 *  010802 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070526 MF,CC  Speed optimization: delegate to the single-pass MACD
 *                when all three MA types are EMA (bit-exact).
 *  100226 MF,CC  #497. The consistency exit leaves the range untouched.
 */

   /**
    * Number of leading input bars {@link Core#macdext} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInFastPeriod Period of the fast MA (default 12; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastMAType MA type for the fast MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowPeriod Period of the slow MA (default 26; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowMAType MA type for the slow MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSignalPeriod Period of the signal-line MA (default 9; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalMAType MA type for the signal line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int macdextLookback( int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType )
   {
      if( optInFastMAType == null ) {
         return -1;
      }
      if( optInSlowMAType == null ) {
         return -1;
      }
      if( optInSignalMAType == null ) {
         return -1;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 10000 ) {
         return -1;
      }
      if( optInFastMAType == MAType.DEFAULT ) {
         optInFastMAType = MAType.SMA;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 10000 ) {
         return -1;
      }
      if( optInSlowMAType == MAType.DEFAULT ) {
         optInSlowMAType = MAType.SMA;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 10000 ) {
         return -1;
      }
      if( optInSignalMAType == MAType.DEFAULT ) {
         optInSignalMAType = MAType.SMA;
      }
      int tempInteger;
      int lookbackLargest;
      /* Find the MA with the largest lookback */
      lookbackLargest = maLookback(optInFastPeriod, optInFastMAType);
      tempInteger = maLookback(optInSlowPeriod, optInSlowMAType);
      if( tempInteger > lookbackLargest ) {
         lookbackLargest = tempInteger;
      }
      /* Add to the largest MA lookback the signal line lookback */
      return lookbackLargest + maLookback(optInSignalPeriod, optInSignalMAType) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#macdext}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInFastPeriod Period of the fast MA (default 12; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastMAType MA type for the fast MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowPeriod Period of the slow MA (default 26; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowMAType MA type for the slow MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSignalPeriod Period of the signal-line MA (default 9; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalMAType MA type for the signal line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int macdextDisplayShift( int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType, int outputIdx )
   {
      if( macdextLookback( optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode macdextImpl( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInFastPeriod,
                        MAType optInFastMAType,
                        int optInSlowPeriod,
                        MAType optInSlowMAType,
                        int optInSignalPeriod,
                        MAType optInSignalMAType,
                        MInteger outBegIdx,
                        MInteger outNBElement,
                        double outMACD[],
                        double outMACDSignal[],
                        double outMACDHist[] )
   {
      double[] slowMABuffer;
      double[] fastMABuffer;
      RetCode retCode;
      int tempInteger;
      MInteger outBegIdx1 = new MInteger();
      MInteger outNbElement1 = new MInteger();
      MInteger outBegIdx2 = new MInteger();
      MInteger outNbElement2 = new MInteger();
      int lookbackTotal;
      int lookbackSignal;
      int lookbackLargest;
      int i;
      MAType tempMAType;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastMAType == MAType.DEFAULT ) {
         optInFastMAType = MAType.SMA;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowMAType == MAType.DEFAULT ) {
         optInSlowMAType = MAType.SMA;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalMAType == MAType.DEFAULT ) {
         optInSignalMAType = MAType.SMA;
      }
      if( outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == outMACDHist ) {
         return RetCode.BAD_PARAM ;
      }
      if( optInFastMAType == MAType.EMA && optInSlowMAType == MAType.EMA && optInSignalMAType == MAType.EMA && optInFastPeriod >= 2 && optInSlowPeriod >= 2 && optInSignalPeriod >= 2 ) {
         /* An all-EMA MACDEXT computes exactly what MACD computes. Delegate
          * to its single-pass implementation. Period 1 stays on the generic
          * path: ma() copies the input for it instead of running an EMA
          * recursion.
          */
         OutRange _xr0 = macd(startIdx, endIdx, inReal, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outMACD, outMACDSignal, outMACDHist);
         outBegIdx.value = _xr0.begIdx();
         outNBElement.value = _xr0.count();
         return RetCode.SUCCESS ;
      }
      /* Make sure slow is really slower than
       * the fast period! if not, swap...
       */
      if( optInSlowPeriod < optInFastPeriod ) {
         /* swap period */
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
         /* swap type */
         tempMAType = optInSlowMAType;
         optInSlowMAType = optInFastMAType;
         optInFastMAType = tempMAType;
      }
      /* Find the MA with the largest lookback */
      lookbackLargest = maLookback(optInFastPeriod, optInFastMAType);
      tempInteger = maLookback(optInSlowPeriod, optInSlowMAType);
      if( tempInteger > lookbackLargest ) {
         lookbackLargest = tempInteger;
      }
      /* Add the lookback needed for the signal line */
      lookbackSignal = maLookback(optInSignalPeriod, optInSignalMAType);
      lookbackTotal = lookbackSignal + lookbackLargest;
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
      /* Allocate intermediate buffer for fast/slow MA. */
      tempInteger = endIdx - startIdx + 1 + lookbackSignal;
      fastMABuffer = new double[(int)(tempInteger * 1)];
      slowMABuffer = new double[(int)(tempInteger * 1)];
      /* Calculate the slow MA.
       *
       * Move back the startIdx to get enough data
       * for the signal period. That way, once the
       * signal calculation is done, all the output
       * will start at the requested 'startIdx'.
       */
      tempInteger = startIdx - lookbackSignal;
      OutRange _xr1 = ma(tempInteger, endIdx, inReal, optInSlowPeriod, optInSlowMAType, slowMABuffer);
      outBegIdx1.value = _xr1.begIdx();
      outNbElement1.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      /* Calculate the fast MA. */
      OutRange _xr2 = ma(tempInteger, endIdx, inReal, optInFastPeriod, optInFastMAType, fastMABuffer);
      outBegIdx2.value = _xr2.begIdx();
      outNbElement2.value = _xr2.count();
      retCode = RetCode.SUCCESS;
      /* Parano tests. Will be removed eventually. */
      if( outBegIdx1.value != tempInteger || outBegIdx2.value != tempInteger || outNbElement1.value != outNbElement2.value || outNbElement1.value != endIdx - startIdx + 1 + lookbackSignal ) {
         return RetCode.BAD_PARAM ;
      }
      /* Calculate (fast MA) - (slow MA). */
      for( i = 0; i < outNbElement1.value; i += 1 ) {
         fastMABuffer[i] = fastMABuffer[i] - slowMABuffer[i];
      }
      /* Copy the result into the output for the caller. */
      /* memmove, not memcpy: fastMABuffer aliases outMACD when the caller buffer is
       * reused as scratch, so source and destination overlap (issue #94).
       */
      System.arraycopy(fastMABuffer, lookbackSignal, outMACD, 0, (endIdx - startIdx + 1) * 1);
      /* Calculate the signal/trigger line. */
      OutRange _xr3 = ma(0, outNbElement1.value - 1, fastMABuffer, optInSignalPeriod, optInSignalMAType, outMACDSignal);
      outBegIdx2.value = _xr3.begIdx();
      outNbElement2.value = _xr3.count();
      retCode = RetCode.SUCCESS;
      /* Calculate the histogram. */
      for( i = 0; i < outNbElement2.value; i += 1 ) {
         outMACDHist[i] = outMACD[i] - outMACDSignal[i];
      }
      /* All done! Indicate the output limits and return success. */
      outBegIdx.value = startIdx;
      outNBElement.value = outNbElement2.value;
      return RetCode.SUCCESS ;
   }
   RetCode macdextImpl( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInFastPeriod,
                        MAType optInFastMAType,
                        int optInSlowPeriod,
                        MAType optInSlowMAType,
                        int optInSignalPeriod,
                        MAType optInSignalMAType,
                        MInteger outBegIdx,
                        MInteger outNBElement,
                        double outMACD[],
                        double outMACDSignal[],
                        double outMACDHist[] )
   {
      double[] slowMABuffer;
      double[] fastMABuffer;
      RetCode retCode;
      int tempInteger;
      MInteger outBegIdx1 = new MInteger();
      MInteger outNbElement1 = new MInteger();
      MInteger outBegIdx2 = new MInteger();
      MInteger outNbElement2 = new MInteger();
      int lookbackTotal;
      int lookbackSignal;
      int lookbackLargest;
      int i;
      MAType tempMAType;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastMAType == MAType.DEFAULT ) {
         optInFastMAType = MAType.SMA;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowMAType == MAType.DEFAULT ) {
         optInSlowMAType = MAType.SMA;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalMAType == MAType.DEFAULT ) {
         optInSignalMAType = MAType.SMA;
      }
      if( outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == outMACDHist ) {
         return RetCode.BAD_PARAM ;
      }
      if( optInFastMAType == MAType.EMA && optInSlowMAType == MAType.EMA && optInSignalMAType == MAType.EMA && optInFastPeriod >= 2 && optInSlowPeriod >= 2 && optInSignalPeriod >= 2 ) {
         OutRange _xr0 = macd(startIdx, endIdx, inReal, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outMACD, outMACDSignal, outMACDHist);
         outBegIdx.value = _xr0.begIdx();
         outNBElement.value = _xr0.count();
         return RetCode.SUCCESS ;
      }
      if( optInSlowPeriod < optInFastPeriod ) {
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
         tempMAType = optInSlowMAType;
         optInSlowMAType = optInFastMAType;
         optInFastMAType = tempMAType;
      }
      lookbackLargest = maLookback(optInFastPeriod, optInFastMAType);
      tempInteger = maLookback(optInSlowPeriod, optInSlowMAType);
      if( tempInteger > lookbackLargest ) {
         lookbackLargest = tempInteger;
      }
      lookbackSignal = maLookback(optInSignalPeriod, optInSignalMAType);
      lookbackTotal = lookbackSignal + lookbackLargest;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      tempInteger = endIdx - startIdx + 1 + lookbackSignal;
      fastMABuffer = new double[(int)(tempInteger * 1)];
      slowMABuffer = new double[(int)(tempInteger * 1)];
      tempInteger = startIdx - lookbackSignal;
      OutRange _xr1 = ma(tempInteger, endIdx, inReal, optInSlowPeriod, optInSlowMAType, slowMABuffer);
      outBegIdx1.value = _xr1.begIdx();
      outNbElement1.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      OutRange _xr2 = ma(tempInteger, endIdx, inReal, optInFastPeriod, optInFastMAType, fastMABuffer);
      outBegIdx2.value = _xr2.begIdx();
      outNbElement2.value = _xr2.count();
      retCode = RetCode.SUCCESS;
      if( outBegIdx1.value != tempInteger || outBegIdx2.value != tempInteger || outNbElement1.value != outNbElement2.value || outNbElement1.value != endIdx - startIdx + 1 + lookbackSignal ) {
         return RetCode.BAD_PARAM ;
      }
      for( i = 0; i < outNbElement1.value; i += 1 ) {
         fastMABuffer[i] = fastMABuffer[i] - slowMABuffer[i];
      }
      System.arraycopy(fastMABuffer, lookbackSignal, outMACD, 0, (endIdx - startIdx + 1) * 1);
      OutRange _xr3 = ma(0, outNbElement1.value - 1, fastMABuffer, optInSignalPeriod, optInSignalMAType, outMACDSignal);
      outBegIdx2.value = _xr3.begIdx();
      outNbElement2.value = _xr3.count();
      retCode = RetCode.SUCCESS;
      for( i = 0; i < outNbElement2.value; i += 1 ) {
         outMACDHist[i] = outMACD[i] - outMACDSignal[i];
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outNbElement2.value;
      return RetCode.SUCCESS ;
   }
   /**
    * MACD variant where the fast, slow, and signal moving averages each use a
    * user-selectable MA type. Outputs the MACD line, its signal line, and their
    * difference (histogram). Hist sign change (MACD crossing its signal line)
    * flags momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/macdext">ta-lib.org/functions/macdext</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>If the slow period is set smaller than the fast period, the fast and slow periods and their MA types are swapped so the slow moving average is always the longer one.</li>
    * <li>A signal period of 1 disables signal-line smoothing for every signal MAType: the signal equals the MACD line and the histogram is zero.</li>
    * <li>{@code TA_MAType_MAMA} ignores its period argument, so it always produces the same series regardless of the period requested. If both {@code optInFastMAType} and {@code optInSlowMAType} are set to MAMA, the fast and slow lines are therefore identical and MACD, Signal, and Hist are all zero at every bar. Select MAMA for only one side to get a meaningful spread.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#macdextLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series.
    * @param optInFastPeriod Period of the fast MA (default 12; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastMAType MA type for the fast MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowPeriod Period of the slow MA (default 26; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowMAType MA type for the slow MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSignalPeriod Period of the signal-line MA (default 9; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalMAType MA type for the signal line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outMACD MACD line: fast MA minus slow MA. Must hold at least
    *        {@code endIdx - max(startIdx, macdextLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDSignal Signal line: MA of the MACD line. Must hold at least
    *        {@code endIdx - max(startIdx, macdextLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDHist Histogram: MACD minus signal. Must hold at least
    *        {@code endIdx - max(startIdx, macdextLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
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
    * @see Core#macd
    * @see Core#macdfix
    * @see Core#ma
    * @see Core#ema
    * @see Core#apo
    * @see Core#ppo
    */
   public OutRange macdext( int startIdx,
                            int endIdx,
                            double inReal[],
                            int optInFastPeriod,
                            MAType optInFastMAType,
                            int optInSlowPeriod,
                            MAType optInSlowMAType,
                            int optInSignalPeriod,
                            MAType optInSignalMAType,
                            double outMACD[],
                            double outMACDSignal[],
                            double outMACDHist[] )
   {
      requireIndexRange("MACDEXT", startIdx, endIdx);
      requireArgument("MACDEXT", "optInFastMAType", optInFastMAType);
      requireArgument("MACDEXT", "optInSlowMAType", optInSlowMAType);
      requireArgument("MACDEXT", "optInSignalMAType", optInSignalMAType);
      int guardStart = clampedStart("MACDEXT", startIdx, macdextLookback(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MACDEXT", "inReal", inReal, guardInLen);
      requireLength("MACDEXT", "outMACD", outMACD, guardOutLen);
      requireLength("MACDEXT", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACDEXT", "outMACDHist", outMACDHist, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = macdextImpl(startIdx, endIdx, inReal, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MACDEXT", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * MACD variant where the fast, slow, and signal moving averages each use a
    * user-selectable MA type. Outputs the MACD line, its signal line, and their
    * difference (histogram). Hist sign change (MACD crossing its signal line)
    * flags momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/macdext">ta-lib.org/functions/macdext</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>If the slow period is set smaller than the fast period, the fast and slow periods and their MA types are swapped so the slow moving average is always the longer one.</li>
    * <li>A signal period of 1 disables signal-line smoothing for every signal MAType: the signal equals the MACD line and the histogram is zero.</li>
    * <li>{@code TA_MAType_MAMA} ignores its period argument, so it always produces the same series regardless of the period requested. If both {@code optInFastMAType} and {@code optInSlowMAType} are set to MAMA, the fast and slow lines are therefore identical and MACD, Signal, and Hist are all zero at every bar. Select MAMA for only one side to get a meaningful spread.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#macdextLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series.
    * @param optInFastPeriod Period of the fast MA (default 12; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastMAType MA type for the fast MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowPeriod Period of the slow MA (default 26; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowMAType MA type for the slow MA (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSignalPeriod Period of the signal-line MA (default 9; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalMAType MA type for the signal line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outMACD MACD line: fast MA minus slow MA. Must hold at least
    *        {@code endIdx - max(startIdx, macdextLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDSignal Signal line: MA of the MACD line. Must hold at least
    *        {@code endIdx - max(startIdx, macdextLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDHist Histogram: MACD minus signal. Must hold at least
    *        {@code endIdx - max(startIdx, macdextLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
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
    * @see Core#macd
    * @see Core#macdfix
    * @see Core#ma
    * @see Core#ema
    * @see Core#apo
    * @see Core#ppo
    */
   public OutRange macdext( int startIdx,
                            int endIdx,
                            float inReal[],
                            int optInFastPeriod,
                            MAType optInFastMAType,
                            int optInSlowPeriod,
                            MAType optInSlowMAType,
                            int optInSignalPeriod,
                            MAType optInSignalMAType,
                            double outMACD[],
                            double outMACDSignal[],
                            double outMACDHist[] )
   {
      requireIndexRange("MACDEXT", startIdx, endIdx);
      requireArgument("MACDEXT", "optInFastMAType", optInFastMAType);
      requireArgument("MACDEXT", "optInSlowMAType", optInSlowMAType);
      requireArgument("MACDEXT", "optInSignalMAType", optInSignalMAType);
      int guardStart = clampedStart("MACDEXT", startIdx, macdextLookback(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MACDEXT", "inReal", inReal, guardInLen);
      requireLength("MACDEXT", "outMACD", outMACD, guardOutLen);
      requireLength("MACDEXT", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACDEXT", "outMACDHist", outMACDHist, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = macdextImpl(startIdx, endIdx, inReal, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MACDEXT", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MACDEXT stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#macdext} over the same series.
    * Open with {@link Core#macdextOpen}; there is no close — the handle is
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
   public static final class MacdextStream {
      private Core core;
      private int optInFastPeriod;
      private MAType optInFastMAType;
      private int optInSlowPeriod;
      private MAType optInSlowMAType;
      private int optInSignalPeriod;
      private MAType optInSignalMAType;
      private double cur_outMACD;
      private double cur_outMACDSignal;
      private double cur_outMACDHist;
      private MaStream sub0;
      private MaStream sub1;
      private MaStream sub2;
      private MacdStream arm;
      private int outRangeBegIdx;
      private int outRangeCount;

      private MacdextStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#macdext} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(MacdextOut)} keeps answering the previous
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
            throw failure("MACDEXT advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private MacdextStream( MacdextStream other ) {
         this.core = other.core;
         this.optInFastPeriod = other.optInFastPeriod;
         this.optInFastMAType = other.optInFastMAType;
         this.optInSlowPeriod = other.optInSlowPeriod;
         this.optInSlowMAType = other.optInSlowMAType;
         this.optInSignalPeriod = other.optInSignalPeriod;
         this.optInSignalMAType = other.optInSignalMAType;
         this.cur_outMACD = other.cur_outMACD;
         this.cur_outMACDSignal = other.cur_outMACDSignal;
         this.cur_outMACDHist = other.cur_outMACDHist;
         this.sub0 = other.sub0 == null ? null : new MaStream(other.sub0);
         this.sub1 = other.sub1 == null ? null : new MaStream(other.sub1);
         this.sub2 = other.sub2 == null ? null : new MaStream(other.sub2);
         this.arm = other.arm == null ? null : new MacdStream(other.arm);
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(MacdextOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, MacdextOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("MACDEXT update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("MACDEXT update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MACDEXT update", "inReal");
         if( this.arm != null ) {
            MacdOut armOut = new MacdOut();
            this.arm.update(inReal, armOut);
            this.cur_outMACD = armOut.macd;
            this.cur_outMACDSignal = armOut.macdSignal;
            this.cur_outMACDHist = armOut.macdHist;
         } else {
            core.macdextStepImpl(this, inReal);
         }
         this.outRangeCount++;
         out.macd = this.cur_outMACD;
         out.macdSignal = this.cur_outMACDSignal;
         out.macdHist = this.cur_outMACDHist;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inReal, MacdextOut out ) {
         requireArgument("MACDEXT peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MACDEXT peek", "inReal");
         MacdextStream sp = this;
         if( sp.arm != null ) {
            MacdOut armOut = new MacdOut();
            sp.arm.peek(inReal, armOut);
            out.macd = armOut.macd;
            out.macdSignal = armOut.macdSignal;
            out.macdHist = armOut.macdHist;
            return;
         }
         double cur_slowMABuffer = 0.0;
         double cur_fastMABuffer = 0.0;
         double cur_outMACDSignal = 0.0;
         double cur_outMACDHist = 0.0;
         double cur_outMACD = 0.0;
         /* Pipeline the new bar through the sub-streams (batch tail order). */
         cur_slowMABuffer = sp.sub0.peek(inReal);
         cur_fastMABuffer = sp.sub1.peek(inReal);
         /* Combine map (batch tail, per bar). */
         cur_fastMABuffer = cur_fastMABuffer - cur_slowMABuffer;
         cur_outMACDSignal = sp.sub2.peek(cur_fastMABuffer);
         /* Combine map (batch tail, per bar). */
         cur_outMACDHist = cur_fastMABuffer - cur_outMACDSignal;
         cur_outMACD = cur_fastMABuffer;
         out.macd = cur_outMACD;
         out.macdSignal = cur_outMACDSignal;
         out.macdHist = cur_outMACDHist;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( MacdextOut out ) {
         requireArgument("MACDEXT value", "out", out);
         out.macd = this.cur_outMACD;
         out.macdSignal = this.cur_outMACDSignal;
         out.macdHist = this.cur_outMACDHist;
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
      public MacdextStream clone() {
         return new MacdextStream(this);
      }
   }

   /**
    * The outputs of one MACDEXT bar, written by the stream into an object the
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
   public static final class MacdextOut {
      /** MACD line: fast MA minus slow MA. */
      public double macd;
      /** Signal line: MA of the MACD line. */
      public double macdSignal;
      /** Histogram: MACD minus signal. */
      public double macdHist;
   }
   private void macdextStepImpl( MacdextStream sp, double inReal )
   {
      double cur_slowMABuffer = 0.0;
      double cur_fastMABuffer = 0.0;
      double cur_outMACDSignal = 0.0;
      double cur_outMACDHist = 0.0;
      /* Pipeline the new bar through the sub-streams (batch tail order). */
      cur_slowMABuffer = sp.sub0.update(inReal);
      cur_fastMABuffer = sp.sub1.update(inReal);
      /* Combine map (batch tail, per bar). */
      cur_fastMABuffer = cur_fastMABuffer - cur_slowMABuffer;
      cur_outMACDSignal = sp.sub2.update(cur_fastMABuffer);
      /* Combine map (batch tail, per bar). */
      cur_outMACDHist = cur_fastMABuffer - cur_outMACDSignal;
      sp.cur_outMACD = cur_fastMABuffer;
      sp.cur_outMACDSignal = cur_outMACDSignal;
      sp.cur_outMACDHist = cur_outMACDHist;
   }
   private RetCode macdextOpenArm( MacdextStream sp, double inReal[], int startIdx, int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[], int outStride )
   {
      MacdStream arm;
      if( outStride == 1 ) {
         arm = macdOpenAndFillInternal(inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      } else {
         arm = macdOpenInternal(inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
         outBegIdx.value = arm.outRange().begIdx();
         outNBElement.value = arm.outRange().count();
      }
      sp.arm = arm;
      sp.optInFastPeriod = optInFastPeriod;
      sp.optInFastMAType = optInFastMAType;
      sp.optInSlowPeriod = optInSlowPeriod;
      sp.optInSlowMAType = optInSlowMAType;
      sp.optInSignalPeriod = optInSignalPeriod;
      sp.optInSignalMAType = optInSignalMAType;
      sp.cur_outMACD = arm.cur_outMACD;
      sp.cur_outMACDSignal = arm.cur_outMACDSignal;
      sp.cur_outMACDHist = arm.cur_outMACDHist;
      return RetCode.SUCCESS;
   }
   private RetCode macdextOpenImpl( MacdextStream sp, double inReal[], int startIdx, int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[], int outStride )
   {
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastMAType == MAType.DEFAULT ) {
         optInFastMAType = MAType.SMA;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowMAType == MAType.DEFAULT ) {
         optInSlowMAType = MAType.SMA;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalMAType == MAType.DEFAULT ) {
         optInSignalMAType = MAType.SMA;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( historyLen < macdextLookback(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInFastMAType == MAType.EMA && optInSlowMAType == MAType.EMA && optInSignalMAType == MAType.EMA && optInFastPeriod >= 2 && optInSlowPeriod >= 2 && optInSignalPeriod >= 2 ) {
         return macdextOpenArm(sp, inReal, startIdx, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist, outStride);
      }
      double[] slowMABuffer;
      double[] fastMABuffer;
      RetCode retCode;
      int tempInteger;
      MInteger outBegIdx1 = new MInteger();
      MInteger outNbElement1 = new MInteger();
      MInteger outBegIdx2 = new MInteger();
      MInteger outNbElement2 = new MInteger();
      int lookbackTotal;
      int lookbackSignal;
      int lookbackLargest;
      int i;
      MAType tempMAType;
      double[] sc_outMACD = outStride == 1 ? outMACD : new double[historyLen];
      double[] sc_outMACDSignal = outStride == 1 ? outMACDSignal : new double[historyLen];
      double[] sc_outMACDHist = outStride == 1 ? outMACDHist : new double[historyLen];
      int lagNb0 = 0;
      int lagNb1 = 0;
      int lagNb2 = 0;
      /* Make sure slow is really slower than
       * the fast period! if not, swap...
       */
      if( optInSlowPeriod < optInFastPeriod ) {
         /* swap period */
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
         /* swap type */
         tempMAType = optInSlowMAType;
         optInSlowMAType = optInFastMAType;
         optInFastMAType = tempMAType;
      }
      /* Find the MA with the largest lookback */
      lookbackLargest = maLookback(optInFastPeriod, optInFastMAType);
      tempInteger = maLookback(optInSlowPeriod, optInSlowMAType);
      if( tempInteger > lookbackLargest ) {
         lookbackLargest = tempInteger;
      }
      /* Add the lookback needed for the signal line */
      lookbackSignal = maLookback(optInSignalPeriod, optInSignalMAType);
      lookbackTotal = lookbackSignal + lookbackLargest;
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
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Allocate intermediate buffer for fast/slow MA. */
      tempInteger = endIdx - startIdx + 1 + lookbackSignal;
      fastMABuffer = new double[(int)(tempInteger * 1)];
      slowMABuffer = new double[(int)(tempInteger * 1)];
      /* Calculate the slow MA.
       *
       * Move back the startIdx to get enough data
       * for the signal period. That way, once the
       * signal calculation is done, all the output
       * will start at the requested 'startIdx'.
       */
      tempInteger = startIdx - lookbackSignal;
      /* Sub-stream 0: ma over `inReal`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub0 = maOpenAndFillInternal(inReal, tempInteger, optInSlowPeriod, optInSlowMAType, outBegIdx1, outNbElement1, slowMABuffer);
      retCode = RetCode.SUCCESS;
      /* Calculate the fast MA. */
      /* Sub-stream 1: ma over `inReal`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub1 = maOpenAndFillInternal(inReal, tempInteger, optInFastPeriod, optInFastMAType, outBegIdx2, outNbElement2, fastMABuffer);
      retCode = RetCode.SUCCESS;
      lagNb0 = outNbElement2.value;
      /* Parano tests. Will be removed eventually. */
      if( outBegIdx1.value != tempInteger || outBegIdx2.value != tempInteger || outNbElement1.value != outNbElement2.value || outNbElement1.value != endIdx - startIdx + 1 + lookbackSignal ) {
         return RetCode.BAD_PARAM ;
      }
      /* Calculate (fast MA) - (slow MA). */
      lagNb1 = outNbElement1.value;
      if( outNbElement1.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( lagNb0 - outNbElement1.value != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      for( i = 0; i < outNbElement1.value; i += 1 ) {
         fastMABuffer[i] = fastMABuffer[i] - slowMABuffer[i];
      }
      /* Copy the result into the output for the caller. */
      /* memmove, not memcpy: fastMABuffer aliases outMACD when the caller buffer is
       * reused as scratch, so source and destination overlap (issue #94).
       */
      lagNb2 = endIdx - startIdx + 1;
      if( endIdx - startIdx < 0 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( lagNb1 - lookbackSignal - (endIdx - startIdx + 1) != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      System.arraycopy(fastMABuffer, lookbackSignal, sc_outMACD, 0, (endIdx - startIdx + 1) * 1);
      /* Calculate the signal/trigger line. */
      /* Sub-stream 2: ma over `fastMABuffer`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub2 = maOpenAndFillInternal(java.util.Arrays.copyOfRange(fastMABuffer, 0, (outNbElement1.value - 1) + 1), 0, optInSignalPeriod, optInSignalMAType, outBegIdx2, outNbElement2, sc_outMACDSignal);
      retCode = RetCode.SUCCESS;
      /* Calculate the histogram. */
      if( outNbElement2.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( lagNb2 - outNbElement2.value != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      for( i = 0; i < outNbElement2.value; i += 1 ) {
         sc_outMACDHist[i] = sc_outMACD[i] - sc_outMACDSignal[i];
      }
      /* All done! Indicate the output limits and return success. */
      outBegIdx.value = startIdx;
      outNBElement.value = outNbElement2.value;
      /* Capture the live producer state + sub handles. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( lagNb2 - outNBElement.value != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInFastPeriod = optInFastPeriod;
      sp.optInFastMAType = optInFastMAType;
      sp.optInSlowPeriod = optInSlowPeriod;
      sp.optInSlowMAType = optInSlowMAType;
      sp.optInSignalPeriod = optInSignalPeriod;
      sp.optInSignalMAType = optInSignalMAType;
      sp.sub0 = sub0;
      sp.sub1 = sub1;
      sp.sub2 = sub2;
      sp.cur_outMACD = sc_outMACD[outNBElement.value - 1];
      sp.cur_outMACDSignal = sc_outMACDSignal[outNBElement.value - 1];
      sp.cur_outMACDHist = sc_outMACDHist[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* macdextOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MacdextStream macdextOpenAndFillInternal( double inReal[], int startIdx, int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[] )
   {
      MacdextStream sp = new MacdextStream(this);
      RetCode retCode = macdextOpenImpl(sp, inReal, startIdx, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MACDEXT openAndFill", inReal.length, startIdx, macdextLookback(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType));
      }
      throw streamFailure("MACDEXT openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind macdextOpen (composition seam). */
   MacdextStream macdextOpenInternal( double inReal[], int startIdx, int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType )
   {
      MacdextStream sp = new MacdextStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outMACD = new double[1];
      double[] sink_outMACDSignal = new double[1];
      double[] sink_outMACDHist = new double[1];
      RetCode retCode = macdextOpenImpl(sp, inReal, startIdx, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, sink_outMACD, sink_outMACDSignal, sink_outMACDHist, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MACDEXT open", inReal.length, startIdx, macdextLookback(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType));
      }
      throw streamFailure("MACDEXT open", retCode);
   }
   /**
    * Open a live MACDEXT stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#macdext} at that bar.
    * <p>The history must hold at least {@code macdextLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link MAType#DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MacdextStream macdextOpen( double inReal[], int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType )
   {
      requireArgument("MACDEXT open", "inReal", inReal);
      requireHistory("MACDEXT open", inReal.length);
      requireArgument("MACDEXT open", "optInFastMAType", optInFastMAType);
      requireArgument("MACDEXT open", "optInSlowMAType", optInSlowMAType);
      requireArgument("MACDEXT open", "optInSignalMAType", optInSignalMAType);
      return macdextOpenInternal(inReal, 0, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType);
   }
   /**
    * {@link Core#macdextOpen} that also fills the output array(s) bit-identically
    * to {@link Core#macdext} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MacdextStream#outRange()}.
    */
   public MacdextStream macdextOpenAndFill( double inReal[], int optInFastPeriod, MAType optInFastMAType, int optInSlowPeriod, MAType optInSlowMAType, int optInSignalPeriod, MAType optInSignalMAType, double outMACD[], double outMACDSignal[], double outMACDHist[] )
   {
      requireArgument("MACDEXT openAndFill", "inReal", inReal);
      requireHistory("MACDEXT openAndFill", inReal.length);
      requireArgument("MACDEXT openAndFill", "optInFastMAType", optInFastMAType);
      requireArgument("MACDEXT openAndFill", "optInSlowMAType", optInSlowMAType);
      requireArgument("MACDEXT openAndFill", "optInSignalMAType", optInSignalMAType);
      int guardOutLen = openFillCount("MACDEXT openAndFill", inReal.length, macdextLookback(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType));
      requireLength("MACDEXT openAndFill", "outMACD", outMACD, guardOutLen);
      requireLength("MACDEXT openAndFill", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACDEXT openAndFill", "outMACDHist", outMACDHist, guardOutLen);
      if( outMACD == inReal || outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == inReal || outMACDSignal == outMACDHist || outMACDHist == inReal ) {
         throw streamFailure("MACDEXT openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return macdextOpenAndFillInternal(inReal, 0, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
   }
