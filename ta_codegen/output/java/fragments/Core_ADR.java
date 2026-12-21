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
 *  090426 MF,CC  Initial version (#367).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Stream alternate reads the leaving value at its step (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC  Stream divides by the period converted once (#690).
 */

   /**
    * Number of leading input bars {@link Core#adr} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bar ranges averaged. Published
    *        conventions differ and none is authoritative: TradingView's ADR indicator
    *        page works its example over 7 bars, TC2000's over 10, and the Qullamaggie
    *        screener community reads "ADR" as 20. The value shipped here is ATR's, so
    *        the two volatility measures are comparable out of the box (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int adrLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#adr}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bar ranges averaged. Published
    *        conventions differ and none is authoritative: TradingView's ADR indicator
    *        page works its example over 7 bars, TC2000's over 10, and the Qullamaggie
    *        screener community reads "ADR" as 20. The value shipped here is ATR's, so
    *        the two volatility measures are comparable out of the box (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int adrDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( adrLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode adrImpl( int startIdx,
                    int endIdx,
                    double inHigh[],
                    double inLow[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double periodTotal;
      double trailingValue;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int resumInterval;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* This is the arithmetic of ta_codegen/input/sma/sma.c with inReal[x]
       * replaced by (inHigh[x] - inLow[x]): the same running-sum order, the same
       * read-before-write of the trailing term, the same copy at period 1, and
       * the same divide by the period. The leaving value starts at 0.0, so the
       * first step is the exact add that ends sma.c's seed. Keeping the
       * arithmetic identical is what makes the composed reference in test_adr.c
       * -- TA_SUB followed by TA_SMA -- bit-exact rather than merely close.
       *
       * In particular the last statement divides; it does NOT multiply by a
       * precomputed 1/period, which would cost up to one ULP against TA_SMA and
       * silently downgrade that memcmp into a tolerance argument.
       *
       * Averaging the ranges is not the same computation as differencing two
       * averages: SMA(high) - SMA(low) is algebraically equal but subtracts two
       * price-magnitude means to reach a range-magnitude answer, so it inherits
       * the larger scale's rounding.
       */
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
      /* The running total below is not a bit copy of the range at period 1. */
      if( optInTimePeriod == 1 ) {
         i = startIdx;
         outIdx = 0;
         while( i <= endIdx ) {
            outReal[outIdx] = inHigh[i] - inLow[i];
            i += 1;
            outIdx += 1;
         }
      } else {
         /* Add-up the initial period, except for the last value. */
         periodTotal = 0.0;
         trailingIdx = startIdx - lookbackTotal;
         i = trailingIdx;
         while( i < startIdx ) {
            periodTotal += (double)(inHigh[i] - inLow[i]);
            i = i + 1;
         }
         /* Proceed with the calculation for the requested range.
          * Note that this algorithm allows outReal to be the same
          * buffer as either input.
          */
         trailingValue = 0.0;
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
               periodTotal += (double)(inHigh[i] - inLow[i]) - trailingValue;
               i = i + 1;
               trailingValue = (double)(inHigh[trailingIdx] - inLow[trailingIdx]);
               trailingIdx = trailingIdx + 1;
               outReal[outIdx] = periodTotal / (double)optInTimePeriod;
               outIdx = outIdx + 1;
            }
            /* sma.c's re-sum of the previous window, in its order. */
            if( i <= endIdx ) {
               t0 = trailingValue;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = i - lookbackTotal;
               while( j + 3 < i ) {
                  t1 += (double)(inHigh[j] - inLow[j]);
                  t2 += (double)(inHigh[j + 1] - inLow[j + 1]);
                  t3 += (double)(inHigh[j + 2] - inLow[j + 2]);
                  t0 += (double)(inHigh[j + 3] - inLow[j + 3]);
                  j += 4;
               }
               if( j < i ) {
                  t1 += (double)(inHigh[j] - inLow[j]);
               }
               if( j + 1 < i ) {
                  t2 += (double)(inHigh[j + 1] - inLow[j + 1]);
               }
               if( j + 2 < i ) {
                  t3 += (double)(inHigh[j + 2] - inLow[j + 2]);
               }
               for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               periodTotal = t0 + t1 + (t2 + t3);
               runEndIdx = i + resumInterval - 1;
            }
         }
      }
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode adrImpl( int startIdx,
                    int endIdx,
                    float inHigh[],
                    float inLow[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double periodTotal;
      double trailingValue;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int resumInterval;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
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
         i = startIdx;
         outIdx = 0;
         while( i <= endIdx ) {
            outReal[outIdx] = (double)inHigh[i] - (double)inLow[i];
            i += 1;
            outIdx += 1;
         }
      } else {
         periodTotal = 0.0;
         trailingIdx = startIdx - lookbackTotal;
         i = trailingIdx;
         while( i < startIdx ) {
            periodTotal += (double)((double)inHigh[i] - (double)inLow[i]);
            i = i + 1;
         }
         trailingValue = 0.0;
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
               periodTotal += (double)((double)inHigh[i] - (double)inLow[i]) - trailingValue;
               i = i + 1;
               trailingValue = (double)((double)inHigh[trailingIdx] - (double)inLow[trailingIdx]);
               trailingIdx = trailingIdx + 1;
               outReal[outIdx] = periodTotal / (double)optInTimePeriod;
               outIdx = outIdx + 1;
            }
            if( i <= endIdx ) {
               t0 = trailingValue;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = i - lookbackTotal;
               while( j + 3 < i ) {
                  t1 += (double)((double)inHigh[j] - (double)inLow[j]);
                  t2 += (double)((double)inHigh[j + 1] - (double)inLow[j + 1]);
                  t3 += (double)((double)inHigh[j + 2] - (double)inLow[j + 2]);
                  t0 += (double)((double)inHigh[j + 3] - (double)inLow[j + 3]);
                  j += 4;
               }
               if( j < i ) {
                  t1 += (double)((double)inHigh[j] - (double)inLow[j]);
               }
               if( j + 1 < i ) {
                  t2 += (double)((double)inHigh[j + 1] - (double)inLow[j + 1]);
               }
               if( j + 2 < i ) {
                  t3 += (double)((double)inHigh[j + 2] - (double)inLow[j + 2]);
               }
               for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               periodTotal = t0 + t1 + (t2 + t3);
               runEndIdx = i + resumInterval - 1;
            }
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Average Day Range: the arithmetic mean of the last {@code optInTimePeriod}
    * bar ranges, high minus low. It answers how far price travels <i>within</i>
    * a bar, and is read as a volatility budget — a stop or a target much
    * smaller than ADR is inside the noise the instrument produces on an
    * ordinary bar, one much larger asks for a move that rarely happens. Same
    * family as ATR, and deliberately the narrower member: the range excludes
    * the overnight gap, so on a gapping instrument ADR is systematically
    * smaller than ATR. Having both is the point.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/adr">ta-lib.org/functions/adr</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The mean of the ranges, not the difference of the means. {@code SMA(high) - SMA(low)} is algebraically the same quantity and is what both TradingView pages spell, but it subtracts two price-magnitude averages to reach a range-magnitude answer and inherits the larger scale's rounding; TC2000's {@code AVG(H-L, x)} and kand's {@code SMA(High-Low, period)} spell the form implemented here.</li>
    * <li>The "day" is not a calendar day or a trading session. No TA-Lib function takes a timestamp or a session boundary, so the bars the caller passes <i>are</i> the days — pass daily bars for a daily range, hourly bars for an hourly one. This is the convention VWAP already ships under.</li>
    * <li>{@code high} below {@code low} is not rejected. The library validates ranges and parameters, not price sanity, so a bar entered upside down contributes a negative range and the average simply comes out lower, possibly negative, with no error.</li>
    * <li>Not the width of a Donchian channel. {@code MAX(high, n) - MIN(low, n)} is how far the window's extremes lie apart; ADR is the mean of the per-bar ranges, which is smaller whenever the window trends. {@code DONCHIAN} ships the two extremes that width is built from, not the width itself.</li>
    * <li>The request this function answers ({@code TA-Lib/ta-lib-python#575}) named "Average Day Range" but the freqtrade code behind it computes {@code MAX(close, 24) - MIN(close, 24)}, a channel width on the closes with no averaging and no high/low. That is a different series and already reachable, as {@code TA_SUB(TA_MAX(close, 24), TA_MIN(close, 24))}.</li>
    * <li>No percentage form is emitted. The two published ones disagree by more than 20% on ordinary data — Qullamaggie's {@code 100 · (SMA(high/low, 20) - 1)} averages ratios, TradingView's {@code (SMA(high, 14) - SMA(low, 14)) / close · 100} takes a ratio of averages — so picking one silently would ship a second indicator under this one's name.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#adrLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInTimePeriod Number of bar ranges averaged. Published
    *        conventions differ and none is authoritative: TradingView's ADR indicator
    *        page works its example over 7 bars, TC2000's over 10, and the Qullamaggie
    *        screener community reads "ADR" as 20. The value shipped here is ATR's, so
    *        the two volatility measures are comparable out of the box (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Average bar range over the window, in price units. Must
    *        hold at least {@code endIdx - max(startIdx, adrLookback(...)) + 1} values,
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
    * @see Core#atr
    * @see Core#donchian
    * @see Core#natr
    * @see Core#qstick
    * @see Core#trange
    */
   public OutRange adr( int startIdx,
                        int endIdx,
                        double inHigh[],
                        double inLow[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("ADR", startIdx, endIdx);
      int guardStart = clampedStart("ADR", startIdx, adrLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ADR", "inHigh", inHigh, guardInLen);
      requireLength("ADR", "inLow", inLow, guardInLen);
      requireLength("ADR", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = adrImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ADR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Average Day Range: the arithmetic mean of the last {@code optInTimePeriod}
    * bar ranges, high minus low. It answers how far price travels <i>within</i>
    * a bar, and is read as a volatility budget — a stop or a target much
    * smaller than ADR is inside the noise the instrument produces on an
    * ordinary bar, one much larger asks for a move that rarely happens. Same
    * family as ATR, and deliberately the narrower member: the range excludes
    * the overnight gap, so on a gapping instrument ADR is systematically
    * smaller than ATR. Having both is the point.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/adr">ta-lib.org/functions/adr</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The mean of the ranges, not the difference of the means. {@code SMA(high) - SMA(low)} is algebraically the same quantity and is what both TradingView pages spell, but it subtracts two price-magnitude averages to reach a range-magnitude answer and inherits the larger scale's rounding; TC2000's {@code AVG(H-L, x)} and kand's {@code SMA(High-Low, period)} spell the form implemented here.</li>
    * <li>The "day" is not a calendar day or a trading session. No TA-Lib function takes a timestamp or a session boundary, so the bars the caller passes <i>are</i> the days — pass daily bars for a daily range, hourly bars for an hourly one. This is the convention VWAP already ships under.</li>
    * <li>{@code high} below {@code low} is not rejected. The library validates ranges and parameters, not price sanity, so a bar entered upside down contributes a negative range and the average simply comes out lower, possibly negative, with no error.</li>
    * <li>Not the width of a Donchian channel. {@code MAX(high, n) - MIN(low, n)} is how far the window's extremes lie apart; ADR is the mean of the per-bar ranges, which is smaller whenever the window trends. {@code DONCHIAN} ships the two extremes that width is built from, not the width itself.</li>
    * <li>The request this function answers ({@code TA-Lib/ta-lib-python#575}) named "Average Day Range" but the freqtrade code behind it computes {@code MAX(close, 24) - MIN(close, 24)}, a channel width on the closes with no averaging and no high/low. That is a different series and already reachable, as {@code TA_SUB(TA_MAX(close, 24), TA_MIN(close, 24))}.</li>
    * <li>No percentage form is emitted. The two published ones disagree by more than 20% on ordinary data — Qullamaggie's {@code 100 · (SMA(high/low, 20) - 1)} averages ratios, TradingView's {@code (SMA(high, 14) - SMA(low, 14)) / close · 100} takes a ratio of averages — so picking one silently would ship a second indicator under this one's name.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#adrLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInTimePeriod Number of bar ranges averaged. Published
    *        conventions differ and none is authoritative: TradingView's ADR indicator
    *        page works its example over 7 bars, TC2000's over 10, and the Qullamaggie
    *        screener community reads "ADR" as 20. The value shipped here is ATR's, so
    *        the two volatility measures are comparable out of the box (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Average bar range over the window, in price units. Must
    *        hold at least {@code endIdx - max(startIdx, adrLookback(...)) + 1} values,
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
    * @see Core#atr
    * @see Core#donchian
    * @see Core#natr
    * @see Core#qstick
    * @see Core#trange
    */
   public OutRange adr( int startIdx,
                        int endIdx,
                        float inHigh[],
                        float inLow[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("ADR", startIdx, endIdx);
      int guardStart = clampedStart("ADR", startIdx, adrLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ADR", "inHigh", inHigh, guardInLen);
      requireLength("ADR", "inLow", inLow, guardInLen);
      requireLength("ADR", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = adrImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ADR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using adr_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live ADR stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#adr} over the same series.
    * Open with {@link Core#adrOpen}; there is no close — the handle is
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
   public static final class AdrStream {
      private Core core;
      private int optInTimePeriod;
      private double periodTotal;
      private double periodReal;
      private int lookbackTotal;
      private int resumIntervalMask;
      private int advancedCount;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_derived;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private AdrStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#adr} reports over the same bars: the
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
            throw failure("ADR advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private AdrStream( AdrStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.periodTotal = other.periodTotal;
         this.periodReal = other.periodReal;
         this.lookbackTotal = other.lookbackTotal;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_derived = other.ring_trailingIdx_derived.clone();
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
      public double update( double inHigh, double inLow ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inHigh) && Double.isFinite(inLow) ) {
            core.adrStepImpl(this, inHigh, inLow);
            this.outRangeCount++;
         } else {
            updateEvent(inHigh, inLow);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 )
            this.periodTotal = adrRefresh(this);
         int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inHigh, double inLow ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("ADR update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("ADR update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         core.adrStepImpl(this, inHigh, inLow);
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
      public double peek( double inHigh, double inLow ) {
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("ADR peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         AdrStream sp = this;
         double sum;
         double range;
         double cur_outReal;
         double periodTotal = sp.periodTotal;
         range = (double)(inHigh - inLow);
         sum = periodTotal + (range - sp.ring_trailingIdx_derived[sp.ringPos_trailingIdx]);
         cur_outReal = (sp.optInTimePeriod == 1) ? range : sum / sp.periodReal;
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
      public AdrStream clone() {
         return new AdrStream(this);
      }
   }
   private static double adrRefresh( AdrStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = sp.ring_trailingIdx_derived[sp.ringPos_trailingIdx];
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         tempReal = t0 + sp.ring_trailingIdx_derived[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private void adrStepImpl( AdrStream sp, double inHigh, double inLow )
   {
      double sum;
      double range;
      int ringPosL_trailingIdx;
      int ringCapL_trailingIdx;
      range = (double)(inHigh - inLow);
      sum = sp.periodTotal + (range - sp.ring_trailingIdx_derived[sp.ringPos_trailingIdx]);
      sp.periodTotal = sum;
      sp.cur_outReal = (sp.optInTimePeriod == 1) ? range : sum / sp.periodReal;
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_derived[ringPosL_trailingIdx] = range;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private RetCode adrOpenImpl( AdrStream sp, double inHigh[], double inLow[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double periodTotal;
      double sum = 0;
      double range;
      double tempReal = 0;
      double periodReal;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      int i;
      int j = 0;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int resumInterval;
      int barsUntilResum;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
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
      periodReal = (double)optInTimePeriod;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      i = trailingIdx;
      while( i <= startIdx ) {
         periodTotal += (double)(inHigh[i] - inLow[i]);
         i = i + 1;
      }
      outIdx = 0;
      range = (double)(inHigh[startIdx] - inLow[startIdx]);
      outReal[outIdx * outStride] = (optInTimePeriod == 1) ? range : periodTotal / periodReal;
      outIdx += 1;
      barsUntilResum = resumInterval;
      /* A stream never runs in place: read the leaving value at its step, and
       * re-sum from the bars before i.
       */
      while( i <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = (double)(inHigh[trailingIdx] - inLow[trailingIdx]);
            for( j = i - lookbackTotal; j < i; j += 1 ) {
               tempReal = t0 + (double)(inHigh[j] - inLow[j]);
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            periodTotal = t0 + t1 + (t2 + t3);
         }
         range = (double)(inHigh[i] - inLow[i]);
         sum = periodTotal + (range - (double)(inHigh[trailingIdx] - inLow[trailingIdx]));
         periodTotal = sum;
         i = i + 1;
         trailingIdx = trailingIdx + 1;
         outReal[outIdx * outStride] = (optInTimePeriod == 1) ? range : sum / periodReal;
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
      double[] capRing_trailingIdx_derived = new double[allocN_trailingIdx];
      for( int fillJ = historyLen - cap_trailingIdx; fillJ < historyLen; fillJ++ ) {
         capRing_trailingIdx_derived[fillJ - (historyLen - cap_trailingIdx)] = (double)(inHigh[fillJ] - inLow[fillJ]);
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.periodTotal = periodTotal;
      sp.periodReal = periodReal;
      sp.lookbackTotal = lookbackTotal;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_derived = capRing_trailingIdx_derived;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* adrOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   AdrStream adrOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      AdrStream sp = new AdrStream(this);
      RetCode retCode = adrOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ADR openAndFill", inHigh.length, startIdx, adrLookback(optInTimePeriod));
      }
      throw streamFailure("ADR openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind adrOpen (composition seam). */
   AdrStream adrOpenInternal( double inHigh[], double inLow[], int startIdx, int optInTimePeriod )
   {
      AdrStream sp = new AdrStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = adrOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ADR open", inHigh.length, startIdx, adrLookback(optInTimePeriod));
      }
      throw streamFailure("ADR open", retCode);
   }
   /**
    * Open a live ADR stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#adr} at that bar.
    * <p>The history must hold at least {@code adrLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public AdrStream adrOpen( double inHigh[], double inLow[], int optInTimePeriod )
   {
      requireArgument("ADR open", "inHigh", inHigh);
      requireHistory("ADR open", inHigh.length);
      requireArgument("ADR open", "inLow", inLow);
      requireHistoryLength("ADR open", "inLow", inLow.length, inHigh.length);
      return adrOpenInternal(inHigh, inLow, 0, optInTimePeriod);
   }
   /**
    * {@link Core#adrOpen} that also fills the output array(s) bit-identically
    * to {@link Core#adr} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link AdrStream#outRange()}.
    */
   public AdrStream adrOpenAndFill( double inHigh[], double inLow[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("ADR openAndFill", "inHigh", inHigh);
      requireHistory("ADR openAndFill", inHigh.length);
      requireArgument("ADR openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("ADR openAndFill", inHigh.length, adrLookback(optInTimePeriod));
      requireHistoryLength("ADR openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("ADR openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow ) {
         throw streamFailure("ADR openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return adrOpenAndFillInternal(inHigh, inLow, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
