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
 *  090426 MF,CC  First version (issue #358).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  0 once the lagged EMA decays below the smallest normal double
 *                (#633).
 */

   /**
    * Number of leading input bars {@link Core#cvi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the exponential average of the
    *        high-low spread (default 10; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInROCPeriod How many bars back the percent change reaches
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int cviLookback( int optInTimePeriod, int optInROCPeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 10;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      if( optInROCPeriod == Integer.MIN_VALUE ) {
         optInROCPeriod = 10;
      } else if( optInROCPeriod < 1 || optInROCPeriod > 100000 ) {
         return -1;
      }
      return emaLookback(optInTimePeriod) + rocpLookback(optInROCPeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#cvi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the exponential average of the
    *        high-low spread (default 10; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInROCPeriod How many bars back the percent change reaches
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int cviDisplayShift( int optInTimePeriod, int optInROCPeriod, int outputIdx )
   {
      if( cviLookback( optInTimePeriod, optInROCPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode cviImpl( int startIdx,
                    int endIdx,
                    double inHigh[],
                    double inLow[],
                    int optInTimePeriod,
                    int optInROCPeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double prevEMA;
      double laggedEMA;
      double tempReal;
      double optInK_1;
      double emaBeta;
      int i;
      int today;
      int outIdx;
      int lookbackTotal;
      double[] emaRing;
      int emaRing_Idx = 0;
      int maxIdx_emaRing;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 10;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROCPeriod == Integer.MIN_VALUE ) {
         optInROCPeriod = 10;
      } else if( optInROCPeriod < 1 || optInROCPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* CVI[t] = 100 * (E[t] - E[t-optInROCPeriod]) / E[t-optInROCPeriod], with E
       * an EMA of the high-low spread. The spread is never materialised and the
       * EMA is anchored optInROCPeriod bars behind startIdx.
       *
       * The arithmetic below is TA_EMA's and TA_ROCP's verbatim -- seed sum
       * accumulated from 0.0 in ascending bar order, k*x + beta*prev, and
       * 100*((a-b)/b) under an exact zero test. That is what makes this fused pass
       * bit-identical to composing TA_SUB, TA_EMA and TA_ROCP, which test_cvi.c
       * holds it to memcmp-exact; reshaping any of it breaks that silently. The
       * guard stays an exact `!= 0.0` and never TA_IS_ZERO -- an epsilon band
       * carries the quote unit and would zero the indicator for anything priced
       * under it (issue #253).
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = emaLookback(optInTimePeriod) + rocpLookback(optInROCPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      if( optInROCPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      emaRing = new double[optInROCPeriod];
      maxIdx_emaRing = (optInROCPeriod)-1;
      emaRing_Idx = 0;
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA = inHigh[0] - inLow[0];
         today = 1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += inHigh[today] - inLow[today];
            today += 1;
         }
         prevEMA = tempReal / optInTimePeriod;
      }
      /* The ring keeps only the newest optInROCPeriod values, so pushing every EMA
       * value from the seed bar on leaves exactly the lagged terms the output
       * loop reads.
       */
      emaRing[emaRing_Idx] = prevEMA;
      emaRing_Idx++;
      if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
      while( today < startIdx ) {
         tempReal = inHigh[today] - inLow[today];
         prevEMA = Math.fma(emaBeta, prevEMA, optInK_1 * tempReal);
         today += 1;
         emaRing[emaRing_Idx] = prevEMA;
         emaRing_Idx++;
         if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
      }
      /* Read the expiring slot before overwriting it: that is what makes the lag
       * exactly optInROCPeriod rather than one less.
       */
      outIdx = 0;
      while( today <= endIdx ) {
         tempReal = inHigh[today] - inLow[today];
         prevEMA = Math.fma(emaBeta, prevEMA, optInK_1 * tempReal);
         today += 1;
         laggedEMA = emaRing[emaRing_Idx];
         emaRing[emaRing_Idx] = prevEMA;
         emaRing_Idx++;
         if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
         /* In a flat run the EMA decays to a subnormal floor, where the ROC is
          * rounding noise: below the smallest normal double it answers 0. A NaN
          * still reaches the divide.
          */
         if( !(Math.abs(laggedEMA) < 2.2250738585072014e-308) ) {
            outReal[outIdx++] = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
         } else {
            outReal[outIdx++] = 0.0;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode cviImpl( int startIdx,
                    int endIdx,
                    float inHigh[],
                    float inLow[],
                    int optInTimePeriod,
                    int optInROCPeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double prevEMA;
      double laggedEMA;
      double tempReal;
      double optInK_1;
      double emaBeta;
      int i;
      int today;
      int outIdx;
      int lookbackTotal;
      double[] emaRing;
      int emaRing_Idx = 0;
      int maxIdx_emaRing;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 10;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROCPeriod == Integer.MIN_VALUE ) {
         optInROCPeriod = 10;
      } else if( optInROCPeriod < 1 || optInROCPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = emaLookback(optInTimePeriod) + rocpLookback(optInROCPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      if( optInROCPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      emaRing = new double[optInROCPeriod];
      maxIdx_emaRing = (optInROCPeriod)-1;
      emaRing_Idx = 0;
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA = (double)inHigh[0] - (double)inLow[0];
         today = 1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += (double)inHigh[today] - (double)inLow[today];
            today += 1;
         }
         prevEMA = tempReal / optInTimePeriod;
      }
      emaRing[emaRing_Idx] = prevEMA;
      emaRing_Idx++;
      if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
      while( today < startIdx ) {
         tempReal = (double)inHigh[today] - (double)inLow[today];
         prevEMA = Math.fma(emaBeta, prevEMA, optInK_1 * tempReal);
         today += 1;
         emaRing[emaRing_Idx] = prevEMA;
         emaRing_Idx++;
         if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
      }
      outIdx = 0;
      while( today <= endIdx ) {
         tempReal = (double)inHigh[today] - (double)inLow[today];
         prevEMA = Math.fma(emaBeta, prevEMA, optInK_1 * tempReal);
         today += 1;
         laggedEMA = emaRing[emaRing_Idx];
         emaRing[emaRing_Idx] = prevEMA;
         emaRing_Idx++;
         if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
         if( !(Math.abs(laggedEMA) < 2.2250738585072014e-308) ) {
            outReal[outIdx++] = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
         } else {
            outReal[outIdx++] = 0.0;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Chaikin's Volatility: Marc Chaikin's reading of how fast a market's daily
    * trading range is widening or narrowing. The high-low spread is smoothed by
    * an exponential moving average, and the indicator reports the percent that
    * average has changed over a lookback of its own. Read it as a rate of
    * expansion. Positive means the smoothed range is wider than it was;
    * negative means it has contracted. Chaikin's own interpretation is
    * contrarian on the fast side: a range that widens sharply over a short span
    * is typical of the panic near a market bottom, while a range that narrows
    * steadily over a long span is typical of a market topping out. It measures
    * range, not direction, so it says nothing about which way price is heading.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/cvi">ta-lib.org/functions/cvi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The averaging length and the rate-of-change length are independent, as in Achelis's relay of the author ("an exponential moving average of the difference between the daily high and low prices ... then the percent that this moving average has changed over a specified time period") and in the MathWorks {@code chaikvolat} signature. Implementations that expose a single length are the special case where both are set to the same value.</li>
    * <li>Some vendors default the rate-of-change length to 12 rather than to Achelis's recommendation, which is the same for both lengths.</li>
    * <li>A window whose bars are all exactly flat, high equal to low, leaves the lagged average at zero. CVI reports 0 there. Tulip Indicators and pandas-ta-classic leave the division unguarded and emit NaN; trading-signals returns 0, as here.</li>
    * <li>Implementations disagree on how the inner EMA is seeded. TA-Lib uses its own EMA convention, the simple average of the first {@code optInTimePeriod} spreads, where Tulip Indicators and trading-signals seed from a single raw spread and converge to these values only after many bars. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, TA-Lib seeds it with the first spread instead.</li>
    * <li>CVI inherits EMA's unstable period rather than owning one: {@code TA_SetUnstablePeriod(TA_FUNC_UNST_EMA, ...)} moves CVI's first output too.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#cviLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price.
    * @param inLow Low price.
    * @param optInTimePeriod Number of bars in the exponential average of the
    *        high-low spread (default 10; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInROCPeriod How many bars back the percent change reaches
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal Percent change of the smoothed high-low spread. Must hold
    *        at least {@code endIdx - max(startIdx, cviLookback(...)) + 1} values, and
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
    * @see Core#atr
    * @see Core#natr
    * @see Core#trange
    * @see Core#ema
    * @see Core#rocp
    */
   public OutRange cvi( int startIdx,
                        int endIdx,
                        double inHigh[],
                        double inLow[],
                        int optInTimePeriod,
                        int optInROCPeriod,
                        double outReal[] )
   {
      requireIndexRange("CVI", startIdx, endIdx);
      int guardStart = clampedStart("CVI", startIdx, cviLookback(optInTimePeriod, optInROCPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("CVI", "inHigh", inHigh, guardInLen);
      requireLength("CVI", "inLow", inLow, guardInLen);
      requireLength("CVI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = cviImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("CVI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Chaikin's Volatility: Marc Chaikin's reading of how fast a market's daily
    * trading range is widening or narrowing. The high-low spread is smoothed by
    * an exponential moving average, and the indicator reports the percent that
    * average has changed over a lookback of its own. Read it as a rate of
    * expansion. Positive means the smoothed range is wider than it was;
    * negative means it has contracted. Chaikin's own interpretation is
    * contrarian on the fast side: a range that widens sharply over a short span
    * is typical of the panic near a market bottom, while a range that narrows
    * steadily over a long span is typical of a market topping out. It measures
    * range, not direction, so it says nothing about which way price is heading.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/cvi">ta-lib.org/functions/cvi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The averaging length and the rate-of-change length are independent, as in Achelis's relay of the author ("an exponential moving average of the difference between the daily high and low prices ... then the percent that this moving average has changed over a specified time period") and in the MathWorks {@code chaikvolat} signature. Implementations that expose a single length are the special case where both are set to the same value.</li>
    * <li>Some vendors default the rate-of-change length to 12 rather than to Achelis's recommendation, which is the same for both lengths.</li>
    * <li>A window whose bars are all exactly flat, high equal to low, leaves the lagged average at zero. CVI reports 0 there. Tulip Indicators and pandas-ta-classic leave the division unguarded and emit NaN; trading-signals returns 0, as here.</li>
    * <li>Implementations disagree on how the inner EMA is seeded. TA-Lib uses its own EMA convention, the simple average of the first {@code optInTimePeriod} spreads, where Tulip Indicators and trading-signals seed from a single raw spread and converge to these values only after many bars. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, TA-Lib seeds it with the first spread instead.</li>
    * <li>CVI inherits EMA's unstable period rather than owning one: {@code TA_SetUnstablePeriod(TA_FUNC_UNST_EMA, ...)} moves CVI's first output too.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#cviLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price.
    * @param inLow Low price.
    * @param optInTimePeriod Number of bars in the exponential average of the
    *        high-low spread (default 10; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInROCPeriod How many bars back the percent change reaches
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal Percent change of the smoothed high-low spread. Must hold
    *        at least {@code endIdx - max(startIdx, cviLookback(...)) + 1} values, and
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
    * @see Core#atr
    * @see Core#natr
    * @see Core#trange
    * @see Core#ema
    * @see Core#rocp
    */
   public OutRange cvi( int startIdx,
                        int endIdx,
                        float inHigh[],
                        float inLow[],
                        int optInTimePeriod,
                        int optInROCPeriod,
                        double outReal[] )
   {
      requireIndexRange("CVI", startIdx, endIdx);
      int guardStart = clampedStart("CVI", startIdx, cviLookback(optInTimePeriod, optInROCPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("CVI", "inHigh", inHigh, guardInLen);
      requireLength("CVI", "inLow", inLow, guardInLen);
      requireLength("CVI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = cviImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("CVI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live CVI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#cvi} over the same series.
    * Open with {@link Core#cviOpen}; there is no close — the handle is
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
   public static final class CviStream {
      private Core core;
      private int optInTimePeriod;
      private int optInROCPeriod;
      private double prevEMA;
      private double optInK_1;
      private double emaBeta;
      private int emaRing_Idx;
      private int maxIdx_emaRing;
      private double[] cb_emaRing;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private CviStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#cvi} reports over the same bars: the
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
            throw failure("CVI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private CviStream( CviStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInROCPeriod = other.optInROCPeriod;
         this.prevEMA = other.prevEMA;
         this.optInK_1 = other.optInK_1;
         this.emaBeta = other.emaBeta;
         this.emaRing_Idx = other.emaRing_Idx;
         this.maxIdx_emaRing = other.maxIdx_emaRing;
         this.cb_emaRing = other.cb_emaRing.clone();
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
      public double update( double inHigh, double inLow ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("CVI update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("CVI update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         core.cviStepImpl(this, inHigh, inLow);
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
      public double peek( double inHigh, double inLow ) {
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("CVI peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         CviStream sp = this;
         double laggedEMA;
         double tempReal;
         double cur_outReal;
         int emaRing_Idx = sp.emaRing_Idx;
         double prevEMA = sp.prevEMA;
         tempReal = inHigh - inLow;
         prevEMA = Math.fma(sp.emaBeta, prevEMA, sp.optInK_1 * tempReal);
         laggedEMA = sp.cb_emaRing[emaRing_Idx];
         /* In a flat run the EMA decays to a subnormal floor, where the ROC is
          * rounding noise: below the smallest normal double it answers 0. A NaN
          * still reaches the divide.
          */
         if( !(Math.abs(laggedEMA) < 2.2250738585072014e-308) ) {
            cur_outReal = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
         } else {
            cur_outReal = 0.0;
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
      public CviStream clone() {
         return new CviStream(this);
      }
   }
   private void cviStepImpl( CviStream sp, double inHigh, double inLow )
   {
      double laggedEMA;
      double tempReal;
      tempReal = inHigh - inLow;
      sp.prevEMA = Math.fma(sp.emaBeta, sp.prevEMA, sp.optInK_1 * tempReal);
      laggedEMA = sp.cb_emaRing[sp.emaRing_Idx];
      sp.cb_emaRing[sp.emaRing_Idx] = sp.prevEMA;
      sp.emaRing_Idx = sp.emaRing_Idx + 1;
      if( sp.emaRing_Idx > sp.maxIdx_emaRing ) {
         sp.emaRing_Idx = 0;
      }
      /* In a flat run the EMA decays to a subnormal floor, where the ROC is
       * rounding noise: below the smallest normal double it answers 0. A NaN
       * still reaches the divide.
       */
      if( !(Math.abs(laggedEMA) < 2.2250738585072014e-308) ) {
         sp.cur_outReal = 100.0 * ((sp.prevEMA - laggedEMA) / laggedEMA);
      } else {
         sp.cur_outReal = 0.0;
      }
   }
   private RetCode cviOpenImpl( CviStream sp, double inHigh[], double inLow[], int startIdx, int optInTimePeriod, int optInROCPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double prevEMA;
      double laggedEMA = 0;
      double tempReal = 0;
      double optInK_1;
      double emaBeta;
      int i = 0;
      int today;
      int outIdx;
      int lookbackTotal;
      double[] emaRing;
      int emaRing_Idx = 0;
      int maxIdx_emaRing = 0;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 10;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROCPeriod == Integer.MIN_VALUE ) {
         optInROCPeriod = 10;
      } else if( optInROCPeriod < 1 || optInROCPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* CVI[t] = 100 * (E[t] - E[t-optInROCPeriod]) / E[t-optInROCPeriod], with E
       * an EMA of the high-low spread. The spread is never materialised and the
       * EMA is anchored optInROCPeriod bars behind startIdx.
       *
       * The arithmetic below is TA_EMA's and TA_ROCP's verbatim -- seed sum
       * accumulated from 0.0 in ascending bar order, k*x + beta*prev, and
       * 100*((a-b)/b) under an exact zero test. That is what makes this fused pass
       * bit-identical to composing TA_SUB, TA_EMA and TA_ROCP, which test_cvi.c
       * holds it to memcmp-exact; reshaping any of it breaks that silently. The
       * guard stays an exact `!= 0.0` and never TA_IS_ZERO -- an epsilon band
       * carries the quote unit and would zero the indicator for anything priced
       * under it (issue #253).
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = emaLookback(optInTimePeriod) + rocpLookback(optInROCPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInROCPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      emaRing = new double[optInROCPeriod];
      maxIdx_emaRing = (optInROCPeriod)-1;
      emaRing_Idx = 0;
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA = inHigh[0] - inLow[0];
         today = 1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += inHigh[today] - inLow[today];
            today += 1;
         }
         prevEMA = tempReal / optInTimePeriod;
      }
      /* The ring keeps only the newest optInROCPeriod values, so pushing every EMA
       * value from the seed bar on leaves exactly the lagged terms the output
       * loop reads.
       */
      emaRing[emaRing_Idx] = prevEMA;
      emaRing_Idx++;
      if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
      while( today < startIdx ) {
         tempReal = inHigh[today] - inLow[today];
         prevEMA = Math.fma(emaBeta, prevEMA, optInK_1 * tempReal);
         today += 1;
         emaRing[emaRing_Idx] = prevEMA;
         emaRing_Idx++;
         if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
      }
      /* Read the expiring slot before overwriting it: that is what makes the lag
       * exactly optInROCPeriod rather than one less.
       */
      outIdx = 0;
      while( today <= endIdx ) {
         tempReal = inHigh[today] - inLow[today];
         prevEMA = Math.fma(emaBeta, prevEMA, optInK_1 * tempReal);
         today += 1;
         laggedEMA = emaRing[emaRing_Idx];
         emaRing[emaRing_Idx] = prevEMA;
         emaRing_Idx++;
         if( emaRing_Idx > maxIdx_emaRing ) { emaRing_Idx = 0; }
         /* In a flat run the EMA decays to a subnormal floor, where the ROC is
          * rounding noise: below the smallest normal double it answers 0. A NaN
          * still reaches the divide.
          */
         if( !(Math.abs(laggedEMA) < 2.2250738585072014e-308) ) {
            outReal[outIdx++ * outStride] = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
         } else {
            outReal[outIdx++ * outStride] = 0.0;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int capCb_emaRing = maxIdx_emaRing + 1;
      if( capCb_emaRing > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInROCPeriod = optInROCPeriod;
      sp.prevEMA = prevEMA;
      sp.optInK_1 = optInK_1;
      sp.emaBeta = emaBeta;
      sp.emaRing_Idx = emaRing_Idx;
      sp.maxIdx_emaRing = maxIdx_emaRing;
      sp.cb_emaRing = emaRing;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* cviOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   CviStream cviOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInTimePeriod, int optInROCPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      CviStream sp = new CviStream(this);
      RetCode retCode = cviOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("CVI openAndFill", inHigh.length, startIdx, cviLookback(optInTimePeriod, optInROCPeriod));
      }
      throw streamFailure("CVI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind cviOpen (composition seam). */
   CviStream cviOpenInternal( double inHigh[], double inLow[], int startIdx, int optInTimePeriod, int optInROCPeriod )
   {
      CviStream sp = new CviStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = cviOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("CVI open", inHigh.length, startIdx, cviLookback(optInTimePeriod, optInROCPeriod));
      }
      throw streamFailure("CVI open", retCode);
   }
   /**
    * Open a live CVI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#cvi} at that bar.
    * <p>The history must hold at least {@code cviLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public CviStream cviOpen( double inHigh[], double inLow[], int optInTimePeriod, int optInROCPeriod )
   {
      requireArgument("CVI open", "inHigh", inHigh);
      requireHistory("CVI open", inHigh.length);
      requireArgument("CVI open", "inLow", inLow);
      requireHistoryLength("CVI open", "inLow", inLow.length, inHigh.length);
      return cviOpenInternal(inHigh, inLow, 0, optInTimePeriod, optInROCPeriod);
   }
   /**
    * {@link Core#cviOpen} that also fills the output array(s) bit-identically
    * to {@link Core#cvi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link CviStream#outRange()}.
    */
   public CviStream cviOpenAndFill( double inHigh[], double inLow[], int optInTimePeriod, int optInROCPeriod, double outReal[] )
   {
      requireArgument("CVI openAndFill", "inHigh", inHigh);
      requireHistory("CVI openAndFill", inHigh.length);
      requireArgument("CVI openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("CVI openAndFill", inHigh.length, cviLookback(optInTimePeriod, optInROCPeriod));
      requireHistoryLength("CVI openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("CVI openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow ) {
         throw streamFailure("CVI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return cviOpenAndFillInternal(inHigh, inLow, 0, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal);
   }
