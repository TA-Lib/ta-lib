/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  PP       Peter Pudaite
 *  AA       Andrew Atkinson
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120802 MF   Template creation.
 *  101103 PP   Initial creation of code.
 *  112603 MF   Add independent control to the RSI period.
 *  020605 AA   Fix #1117656. NULL pointer assignement.
 *  112426 MF,CC A callee lookback that rejected its MA type is refused (#609).
 */

   /**
    * Number of leading input bars {@link Core#stochrsi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod RSI period (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastK_Period Lookback window for the RSI min/max stochastic
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInFastD_Period Smoothing period for %D (default 3; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastD_MAType MA type used to smooth %D (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int stochrsiLookback( int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType )
   {
      if( optInFastD_MAType == null ) {
         return -1;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return -1;
      }
      if( optInFastD_Period == Integer.MIN_VALUE ) {
         optInFastD_Period = 3;
      } else if( optInFastD_Period < 1 || optInFastD_Period > 100000 ) {
         return -1;
      }
      if( optInFastD_MAType == MAType.DEFAULT ) {
         optInFastD_MAType = MAType.SMA;
      }
      int retValue;
      int stochfLookback;
      /* Below 0 a callee lookback rejected its parameters: an MA type whose period
       * range is narrower than this function's (SSF).
       */
      stochfLookback = stochfLookback(optInFastK_Period, optInFastD_Period, optInFastD_MAType);
      if( stochfLookback < 0 ) {
         return -1 ;
      }
      retValue = rsiLookback(optInTimePeriod) + stochfLookback;
      return retValue ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#stochrsi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod RSI period (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastK_Period Lookback window for the RSI min/max stochastic
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInFastD_Period Smoothing period for %D (default 3; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastD_MAType MA type used to smooth %D (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int stochrsiDisplayShift( int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType, int outputIdx )
   {
      if( stochrsiLookback( optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 2 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode stochrsiImpl( int startIdx,
                         int endIdx,
                         double inReal[],
                         int optInTimePeriod,
                         int optInFastK_Period,
                         int optInFastD_Period,
                         MAType optInFastD_MAType,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outFastK[],
                         double outFastD[] )
   {
      double[] tempRSIBuffer;
      RetCode retCode;
      int lookbackTotal;
      int lookbackSTOCHF;
      int tempArraySize;
      MInteger outBegIdx1 = new MInteger();
      MInteger outBegIdx2 = new MInteger();
      MInteger outNbElement1 = new MInteger();
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastD_Period == Integer.MIN_VALUE ) {
         optInFastD_Period = 3;
      } else if( optInFastD_Period < 1 || optInFastD_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastD_MAType == MAType.DEFAULT ) {
         optInFastD_MAType = MAType.SMA;
      }
      if( outFastK == outFastD ) {
         return RetCode.BAD_PARAM ;
      }
      /* Stochastic RSI
       *
       * Reference: "Stochastic RSI and Dynamic Momentum Index"
       *            by Tushar Chande and Stanley Kroll
       *            Stock&Commodities V.11:5 (189-199)
       *
       * The TA-Lib version offer flexibility beyond what is explain
       * in the Stock&Commodities article.
       *
       * To calculate the "Unsmoothed stochastic RSI" with symetry like
       * explain in the article, keep the optInTimePeriod and optInFastK_Period
       * equal. Example:
       *
       *    unsmoothed stoch RSI 14 : optInTimePeriod   = 14
       *                              optInFastK_Period = 14
       *                              optInFastD_Period = 'x'
       *
       * The outFastK is the unsmoothed RSI discuss in the article.
       *
       * You can set the optInFastD_Period to smooth the RSI. The smooth
       * version will be found in outFastD. The outFastK will still contain
       * the unsmoothed stoch RSI. If you do not care about the smoothing of
       * the StochRSI, just leave optInFastD_Period to 1 and ignore outFastD.
       */
      /* Adjust startIdx to account for the lookback period. */
      lookbackSTOCHF = stochfLookback(optInFastK_Period, optInFastD_Period, optInFastD_MAType);
      if( lookbackSTOCHF < 0 ) {
         return RetCode.BAD_PARAM ;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = rsiLookback(optInTimePeriod) + lookbackSTOCHF;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      tempArraySize = endIdx - startIdx + 1 + lookbackSTOCHF;
      tempRSIBuffer = new double[(int)(tempArraySize * 1)];
      OutRange _xr0 = rsi(startIdx - lookbackSTOCHF, endIdx, inReal, optInTimePeriod, tempRSIBuffer);
      outBegIdx1.value = _xr0.begIdx();
      outNbElement1.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNbElement1.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      OutRange _xr1 = stochf(0, tempArraySize - 1, tempRSIBuffer, tempRSIBuffer, tempRSIBuffer, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outFastK, outFastD);
      outBegIdx2.value = _xr1.begIdx();
      outNBElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      return RetCode.SUCCESS ;
   }
   RetCode stochrsiImpl( int startIdx,
                         int endIdx,
                         float inReal[],
                         int optInTimePeriod,
                         int optInFastK_Period,
                         int optInFastD_Period,
                         MAType optInFastD_MAType,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outFastK[],
                         double outFastD[] )
   {
      double[] tempRSIBuffer;
      RetCode retCode;
      int lookbackTotal;
      int lookbackSTOCHF;
      int tempArraySize;
      MInteger outBegIdx1 = new MInteger();
      MInteger outBegIdx2 = new MInteger();
      MInteger outNbElement1 = new MInteger();
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastD_Period == Integer.MIN_VALUE ) {
         optInFastD_Period = 3;
      } else if( optInFastD_Period < 1 || optInFastD_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastD_MAType == MAType.DEFAULT ) {
         optInFastD_MAType = MAType.SMA;
      }
      if( outFastK == outFastD ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackSTOCHF = stochfLookback(optInFastK_Period, optInFastD_Period, optInFastD_MAType);
      if( lookbackSTOCHF < 0 ) {
         return RetCode.BAD_PARAM ;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = rsiLookback(optInTimePeriod) + lookbackSTOCHF;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      tempArraySize = endIdx - startIdx + 1 + lookbackSTOCHF;
      tempRSIBuffer = new double[(int)(tempArraySize * 1)];
      OutRange _xr0 = rsi(startIdx - lookbackSTOCHF, endIdx, inReal, optInTimePeriod, tempRSIBuffer);
      outBegIdx1.value = _xr0.begIdx();
      outNbElement1.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNbElement1.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      OutRange _xr1 = stochf(0, tempArraySize - 1, tempRSIBuffer, tempRSIBuffer, tempRSIBuffer, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outFastK, outFastD);
      outBegIdx2.value = _xr1.begIdx();
      outNBElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      return RetCode.SUCCESS ;
   }
   /**
    * Applies the Fast Stochastic (STOCHF) oscillator to an RSI series instead
    * of price, measuring where RSI sits within its recent min/max range.
    * Oscillates 0-100; high = RSI near its recent top, low = near its recent
    * bottom.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/stochrsi">ta-lib.org/functions/stochrsi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>To reproduce the original article's unsmoothed Stochastic RSI, set the RSI period equal to the %K period and read the raw %K output.</li>
    * <li>When the RSI's recent range is zero, %K is set to 0 instead of being undefined.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#stochrsiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series fed into the RSI calculation.
    * @param optInTimePeriod RSI period (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastK_Period Lookback window for the RSI min/max stochastic
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInFastD_Period Smoothing period for %D (default 3; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastD_MAType MA type used to smooth %D (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF; {@code MAType.DEFAULT} selects the default).
    * @param outFastK Unsmoothed stochastic of the RSI (raw %K) Must hold at
    *        least {@code endIdx - max(startIdx, stochrsiLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
    * @param outFastD %K smoothed over FastD_Period (signal line) Must hold at
    *        least {@code endIdx - max(startIdx, stochrsiLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#rsi
    * @see Core#stochf
    * @see Core#stoch
    * @see Core#ma
    */
   public OutRange stochrsi( int startIdx,
                             int endIdx,
                             double inReal[],
                             int optInTimePeriod,
                             int optInFastK_Period,
                             int optInFastD_Period,
                             MAType optInFastD_MAType,
                             double outFastK[],
                             double outFastD[] )
   {
      requireIndexRange("STOCHRSI", startIdx, endIdx);
      requireArgument("STOCHRSI", "optInFastD_MAType", optInFastD_MAType);
      int guardStart = clampedStart("STOCHRSI", startIdx, stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("STOCHRSI", "inReal", inReal, guardInLen);
      requireLength("STOCHRSI", "outFastK", outFastK, guardOutLen);
      requireLength("STOCHRSI", "outFastD", outFastD, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = stochrsiImpl(startIdx, endIdx, inReal, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("STOCHRSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Applies the Fast Stochastic (STOCHF) oscillator to an RSI series instead
    * of price, measuring where RSI sits within its recent min/max range.
    * Oscillates 0-100; high = RSI near its recent top, low = near its recent
    * bottom.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/stochrsi">ta-lib.org/functions/stochrsi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>To reproduce the original article's unsmoothed Stochastic RSI, set the RSI period equal to the %K period and read the raw %K output.</li>
    * <li>When the RSI's recent range is zero, %K is set to 0 instead of being undefined.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#stochrsiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series fed into the RSI calculation.
    * @param optInTimePeriod RSI period (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastK_Period Lookback window for the RSI min/max stochastic
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInFastD_Period Smoothing period for %D (default 3; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInFastD_MAType MA type used to smooth %D (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF; {@code MAType.DEFAULT} selects the default).
    * @param outFastK Unsmoothed stochastic of the RSI (raw %K) Must hold at
    *        least {@code endIdx - max(startIdx, stochrsiLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
    * @param outFastD %K smoothed over FastD_Period (signal line) Must hold at
    *        least {@code endIdx - max(startIdx, stochrsiLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#rsi
    * @see Core#stochf
    * @see Core#stoch
    * @see Core#ma
    */
   public OutRange stochrsi( int startIdx,
                             int endIdx,
                             float inReal[],
                             int optInTimePeriod,
                             int optInFastK_Period,
                             int optInFastD_Period,
                             MAType optInFastD_MAType,
                             double outFastK[],
                             double outFastD[] )
   {
      requireIndexRange("STOCHRSI", startIdx, endIdx);
      requireArgument("STOCHRSI", "optInFastD_MAType", optInFastD_MAType);
      int guardStart = clampedStart("STOCHRSI", startIdx, stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("STOCHRSI", "inReal", inReal, guardInLen);
      requireLength("STOCHRSI", "outFastK", outFastK, guardOutLen);
      requireLength("STOCHRSI", "outFastD", outFastD, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = stochrsiImpl(startIdx, endIdx, inReal, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("STOCHRSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live STOCHRSI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#stochrsi} over the same series.
    * Open with {@link Core#stochrsiOpen}; there is no close — the handle is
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
   public static final class StochrsiStream {
      private Core core;
      private int optInTimePeriod;
      private int optInFastK_Period;
      private int optInFastD_Period;
      private MAType optInFastD_MAType;
      private double cur_outFastK;
      private double cur_outFastD;
      private RsiStream sub0;
      private StochfStream sub1;
      private int outRangeBegIdx;
      private int outRangeCount;

      private StochrsiStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#stochrsi} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(StochrsiOut)} keeps answering the previous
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
            throw failure("STOCHRSI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private StochrsiStream( StochrsiStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInFastK_Period = other.optInFastK_Period;
         this.optInFastD_Period = other.optInFastD_Period;
         this.optInFastD_MAType = other.optInFastD_MAType;
         this.cur_outFastK = other.cur_outFastK;
         this.cur_outFastD = other.cur_outFastD;
         this.sub0 = new RsiStream(other.sub0);
         this.sub1 = new StochfStream(other.sub1);
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(StochrsiOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, StochrsiOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("STOCHRSI update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("STOCHRSI update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("STOCHRSI update", "inReal");
         core.stochrsiStepImpl(this, inReal);
         this.outRangeCount++;
         out.fastK = this.cur_outFastK;
         out.fastD = this.cur_outFastD;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inReal, StochrsiOut out ) {
         requireArgument("STOCHRSI peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("STOCHRSI peek", "inReal");
         StochrsiStream sp = this;
         double cur_tempRSIBuffer = 0.0;
         double cur_outFastK = 0.0;
         double cur_outFastD = 0.0;
         /* Pipeline the new bar through the sub-streams (batch tail order). */
         cur_tempRSIBuffer = sp.sub0.peek(inReal);
         {
            StochfOut subOut1 = new StochfOut();
            sp.sub1.peek(cur_tempRSIBuffer, cur_tempRSIBuffer, cur_tempRSIBuffer, subOut1);
            cur_outFastK = subOut1.fastK;
            cur_outFastD = subOut1.fastD;
         }
         out.fastK = cur_outFastK;
         out.fastD = cur_outFastD;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( StochrsiOut out ) {
         requireArgument("STOCHRSI value", "out", out);
         out.fastK = this.cur_outFastK;
         out.fastD = this.cur_outFastD;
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
      public StochrsiStream clone() {
         return new StochrsiStream(this);
      }
   }

   /**
    * The outputs of one STOCHRSI bar, written by the stream into an object the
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
   public static final class StochrsiOut {
      /** Unsmoothed stochastic of the RSI (raw %K) */
      public double fastK;
      /** %K smoothed over FastD_Period (signal line) */
      public double fastD;
   }
   private void stochrsiStepImpl( StochrsiStream sp, double inReal )
   {
      double cur_tempRSIBuffer = 0.0;
      double cur_outFastK = 0.0;
      double cur_outFastD = 0.0;
      /* Pipeline the new bar through the sub-streams (batch tail order). */
      cur_tempRSIBuffer = sp.sub0.update(inReal);
      {
         StochfOut subOut1 = new StochfOut();
         sp.sub1.update(cur_tempRSIBuffer, cur_tempRSIBuffer, cur_tempRSIBuffer, subOut1);
         cur_outFastK = subOut1.fastK;
         cur_outFastD = subOut1.fastD;
      }
      sp.cur_outFastK = cur_outFastK;
      sp.cur_outFastD = cur_outFastD;
   }
   private RetCode stochrsiOpenImpl( StochrsiStream sp, double inReal[], int startIdx, int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType, MInteger outBegIdx, MInteger outNBElement, double outFastK[], double outFastD[], int outStride )
   {
      double[] tempRSIBuffer;
      RetCode retCode;
      int lookbackTotal;
      int lookbackSTOCHF;
      int tempArraySize;
      MInteger outBegIdx1 = new MInteger();
      MInteger outBegIdx2 = new MInteger();
      MInteger outNbElement1 = new MInteger();
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastD_Period == Integer.MIN_VALUE ) {
         optInFastD_Period = 3;
      } else if( optInFastD_Period < 1 || optInFastD_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastD_MAType == MAType.DEFAULT ) {
         optInFastD_MAType = MAType.SMA;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( historyLen < stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      double[] sc_outFastK = outStride == 1 ? outFastK : new double[historyLen];
      double[] sc_outFastD = outStride == 1 ? outFastD : new double[historyLen];
      /* Stochastic RSI
       *
       * Reference: "Stochastic RSI and Dynamic Momentum Index"
       *            by Tushar Chande and Stanley Kroll
       *            Stock&Commodities V.11:5 (189-199)
       *
       * The TA-Lib version offer flexibility beyond what is explain
       * in the Stock&Commodities article.
       *
       * To calculate the "Unsmoothed stochastic RSI" with symetry like
       * explain in the article, keep the optInTimePeriod and optInFastK_Period
       * equal. Example:
       *
       *    unsmoothed stoch RSI 14 : optInTimePeriod   = 14
       *                              optInFastK_Period = 14
       *                              optInFastD_Period = 'x'
       *
       * The outFastK is the unsmoothed RSI discuss in the article.
       *
       * You can set the optInFastD_Period to smooth the RSI. The smooth
       * version will be found in outFastD. The outFastK will still contain
       * the unsmoothed stoch RSI. If you do not care about the smoothing of
       * the StochRSI, just leave optInFastD_Period to 1 and ignore outFastD.
       */
      /* Adjust startIdx to account for the lookback period. */
      lookbackSTOCHF = stochfLookback(optInFastK_Period, optInFastD_Period, optInFastD_MAType);
      if( lookbackSTOCHF < 0 ) {
         return RetCode.BAD_PARAM ;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = rsiLookback(optInTimePeriod) + lookbackSTOCHF;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      tempArraySize = endIdx - startIdx + 1 + lookbackSTOCHF;
      tempRSIBuffer = new double[(int)(tempArraySize * 1)];
      /* Sub-stream 0: rsi over `inReal`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      RsiStream sub0 = rsiOpenAndFillInternal(inReal, startIdx - lookbackSTOCHF, optInTimePeriod, outBegIdx1, outNbElement1, tempRSIBuffer);
      retCode = RetCode.SUCCESS;
      if( outNbElement1.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Sub-stream 1: stochf over `tempRSIBuffer, tempRSIBuffer, tempRSIBuffer`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      StochfStream sub1 = stochfOpenAndFillInternal(java.util.Arrays.copyOfRange(tempRSIBuffer, 0, (tempArraySize - 1) + 1), java.util.Arrays.copyOfRange(tempRSIBuffer, 0, (tempArraySize - 1) + 1), java.util.Arrays.copyOfRange(tempRSIBuffer, 0, (tempArraySize - 1) + 1), 0, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx2, outNBElement, sc_outFastK, sc_outFastD);
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Capture the live producer state + sub handles. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInFastK_Period = optInFastK_Period;
      sp.optInFastD_Period = optInFastD_Period;
      sp.optInFastD_MAType = optInFastD_MAType;
      sp.sub0 = sub0;
      sp.sub1 = sub1;
      sp.cur_outFastK = sc_outFastK[outNBElement.value - 1];
      sp.cur_outFastD = sc_outFastD[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* stochrsiOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   StochrsiStream stochrsiOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType, MInteger outBegIdx, MInteger outNBElement, double outFastK[], double outFastD[] )
   {
      StochrsiStream sp = new StochrsiStream(this);
      RetCode retCode = stochrsiOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("STOCHRSI openAndFill", inReal.length, startIdx, stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType));
      }
      throw streamFailure("STOCHRSI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind stochrsiOpen (composition seam). */
   StochrsiStream stochrsiOpenInternal( double inReal[], int startIdx, int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType )
   {
      StochrsiStream sp = new StochrsiStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outFastK = new double[1];
      double[] sink_outFastD = new double[1];
      RetCode retCode = stochrsiOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, sink_outFastK, sink_outFastD, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("STOCHRSI open", inReal.length, startIdx, stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType));
      }
      throw streamFailure("STOCHRSI open", retCode);
   }
   /**
    * Open a live STOCHRSI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#stochrsi} at that bar.
    * <p>The history must hold at least {@code stochrsiLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link MAType#DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public StochrsiStream stochrsiOpen( double inReal[], int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType )
   {
      requireArgument("STOCHRSI open", "inReal", inReal);
      requireHistory("STOCHRSI open", inReal.length);
      requireArgument("STOCHRSI open", "optInFastD_MAType", optInFastD_MAType);
      if( stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType) < 0 ) {
         throw streamFailure("STOCHRSI open", RetCode.BAD_PARAM);
      }
      return stochrsiOpenInternal(inReal, 0, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType);
   }
   /**
    * {@link Core#stochrsiOpen} that also fills the output array(s) bit-identically
    * to {@link Core#stochrsi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link StochrsiStream#outRange()}.
    */
   public StochrsiStream stochrsiOpenAndFill( double inReal[], int optInTimePeriod, int optInFastK_Period, int optInFastD_Period, MAType optInFastD_MAType, double outFastK[], double outFastD[] )
   {
      requireArgument("STOCHRSI openAndFill", "inReal", inReal);
      requireHistory("STOCHRSI openAndFill", inReal.length);
      requireArgument("STOCHRSI openAndFill", "optInFastD_MAType", optInFastD_MAType);
      int guardOutLen = openFillCount("STOCHRSI openAndFill", inReal.length, stochrsiLookback(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType));
      requireLength("STOCHRSI openAndFill", "outFastK", outFastK, guardOutLen);
      requireLength("STOCHRSI openAndFill", "outFastD", outFastD, guardOutLen);
      if( outFastK == inReal || outFastK == outFastD || outFastD == inReal ) {
         throw streamFailure("STOCHRSI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return stochrsiOpenAndFillInternal(inReal, 0, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
   }
