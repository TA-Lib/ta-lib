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
 *  090426 MF,CC  Initial version (#369).
 *  123126 MF,CC  Java and Go batch: four bars a pass.
 */

/* Using percentrank_ALT2 for TA_ALT={BATCH,JAVA} */

   /**
    * Number of leading input bars {@link Core#percentrank} consumes before it
    * can produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of preceding values the current value is
    *        ranked against (default 100; range 2..10000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int percentrankLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      return optInTimePeriod ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#percentrank}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of preceding values the current value is
    *        ranked against (default 100; range 2..10000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int percentrankDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( percentrankLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode percentrankImpl( int startIdx,
                            int endIdx,
                            double inReal[],
                            int optInTimePeriod,
                            MInteger outBegIdx,
                            MInteger outNBElement,
                            double outReal[] )
   {
      int today;
      int outIdx;
      int lookbackTotal;
      int i;
      int count;
      int count0;
      int count1;
      int count2;
      int count3;
      double current;
      double value;
      double current0;
      double current1;
      double current2;
      double current3;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = percentrankLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      /* 4 bars a pass over the bars their windows share, then the 3 each window
       * has of its own. A pass reads its windows before it writes their outputs,
       * and the next pass reads past them, so outReal may alias inReal.
       */
      if( optInTimePeriod >= 4 ) {
         while( today + 3 <= endIdx ) {
            current0 = inReal[today];
            current1 = inReal[today + 1];
            current2 = inReal[today + 2];
            current3 = inReal[today + 3];
            count0 = 0;
            count1 = 0;
            count2 = 0;
            count3 = 0;
            for( i = today - optInTimePeriod + 3; i < today; i += 1 ) {
               value = inReal[i];
               count0 += (value < current0) ? 1 : 0;
               count1 += (value < current1) ? 1 : 0;
               count2 += (value < current2) ? 1 : 0;
               count3 += (value < current3) ? 1 : 0;
            }
            count0 += (inReal[today - optInTimePeriod] < current0) ? 1 : 0;
            value = inReal[today - optInTimePeriod + 1];
            count0 += (value < current0) ? 1 : 0;
            count1 += (value < current1) ? 1 : 0;
            value = inReal[today - optInTimePeriod + 2];
            count0 += (value < current0) ? 1 : 0;
            count1 += (value < current1) ? 1 : 0;
            count2 += (value < current2) ? 1 : 0;
            value = inReal[today];
            count1 += (value < current1) ? 1 : 0;
            count2 += (value < current2) ? 1 : 0;
            count3 += (value < current3) ? 1 : 0;
            value = inReal[today + 1];
            count2 += (value < current2) ? 1 : 0;
            count3 += (value < current3) ? 1 : 0;
            count3 += (inReal[today + 2] < current3) ? 1 : 0;
            outReal[outIdx] = (double)count0 / (double)optInTimePeriod * 100.0;
            outReal[outIdx + 1] = (double)count1 / (double)optInTimePeriod * 100.0;
            outReal[outIdx + 2] = (double)count2 / (double)optInTimePeriod * 100.0;
            outReal[outIdx + 3] = (double)count3 / (double)optInTimePeriod * 100.0;
            outIdx += 4;
            today += 4;
         }
      }
      while( today <= endIdx ) {
         current = inReal[today];
         count = 0;
         for( i = optInTimePeriod; i >= 1; i -= 1 ) {
            if( inReal[today - i] < current ) {
               count += 1;
            }
         }
         /* Divide, then scale: 100*count/N rounds differently. */
         outReal[outIdx] = (double)count / (double)optInTimePeriod * 100.0;
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode percentrankImpl( int startIdx,
                            int endIdx,
                            float inReal[],
                            int optInTimePeriod,
                            MInteger outBegIdx,
                            MInteger outNBElement,
                            double outReal[] )
   {
      int today;
      int outIdx;
      int lookbackTotal;
      int i;
      int count;
      int count0;
      int count1;
      int count2;
      int count3;
      double current;
      double value;
      double current0;
      double current1;
      double current2;
      double current3;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = percentrankLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      if( optInTimePeriod >= 4 ) {
         while( today + 3 <= endIdx ) {
            current0 = (double)inReal[today];
            current1 = (double)inReal[today + 1];
            current2 = (double)inReal[today + 2];
            current3 = (double)inReal[today + 3];
            count0 = 0;
            count1 = 0;
            count2 = 0;
            count3 = 0;
            for( i = today - optInTimePeriod + 3; i < today; i += 1 ) {
               value = (double)inReal[i];
               count0 += (value < current0) ? 1 : 0;
               count1 += (value < current1) ? 1 : 0;
               count2 += (value < current2) ? 1 : 0;
               count3 += (value < current3) ? 1 : 0;
            }
            count0 += ((double)inReal[today - optInTimePeriod] < current0) ? 1 : 0;
            value = (double)inReal[today - optInTimePeriod + 1];
            count0 += (value < current0) ? 1 : 0;
            count1 += (value < current1) ? 1 : 0;
            value = (double)inReal[today - optInTimePeriod + 2];
            count0 += (value < current0) ? 1 : 0;
            count1 += (value < current1) ? 1 : 0;
            count2 += (value < current2) ? 1 : 0;
            value = (double)inReal[today];
            count1 += (value < current1) ? 1 : 0;
            count2 += (value < current2) ? 1 : 0;
            count3 += (value < current3) ? 1 : 0;
            value = (double)inReal[today + 1];
            count2 += (value < current2) ? 1 : 0;
            count3 += (value < current3) ? 1 : 0;
            count3 += ((double)inReal[today + 2] < current3) ? 1 : 0;
            outReal[outIdx] = (double)count0 / (double)optInTimePeriod * 100.0;
            outReal[outIdx + 1] = (double)count1 / (double)optInTimePeriod * 100.0;
            outReal[outIdx + 2] = (double)count2 / (double)optInTimePeriod * 100.0;
            outReal[outIdx + 3] = (double)count3 / (double)optInTimePeriod * 100.0;
            outIdx += 4;
            today += 4;
         }
      }
      while( today <= endIdx ) {
         current = (double)inReal[today];
         count = 0;
         for( i = optInTimePeriod; i >= 1; i -= 1 ) {
            if( (double)inReal[today - i] < current ) {
               count += 1;
            }
         }
         outReal[outIdx] = (double)count / (double)optInTimePeriod * 100.0;
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Percent Rank: where the current value sits inside the distribution of the
    * values that came before it, as a percentage. Each bar is compared against
    * the {@code optInTimePeriod} values immediately preceding it — the current
    * bar is not part of its own comparison set — and the output is the share of
    * them it exceeds. 0 means the current value is at or below every one of
    * them, 100 means it is above all of them, 50 means it is above half. It is
    * a distribution-relative reading rather than a price-relative one: unlike
    * an oscillator built from ranges or averages, it says nothing about how far
    * the value moved, only how many of its recent predecessors it overtook.
    * That makes it flat-scaled across instruments and directly comparable
    * between them. It is best known as the third leg of Connors' ConnorsRSI,
    * applied there to one-day returns rather than to price.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/percentrank">ta-lib.org/functions/percentrank</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Ties are strict: a predecessor equal to the current value is not counted. A constant series therefore reports 0 on every bar. TradingView's {@code ta.percentrank} counts ties as well (less-than-or-equal), which reports 100 on that same series; Pine parity is a different function, not a variant of this one, and the two agree only on windows with no repeated values.</li>
    * <li>+0.0 and -0.0 compare equal, so a sign-only difference never contributes to the count.</li>
    * <li>Finite input is a precondition. A NaN in the window fails every comparison, so it silently lowers the rank instead of propagating: the output stays finite and no error is reported.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#percentrankLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/value series.
    * @param optInTimePeriod Number of preceding values the current value is
    *        ranked against (default 100; range 2..10000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal Percentage of the preceding window strictly below the
    *        current value, 0 to 100. Must hold at least
    *        {@code endIdx - max(startIdx, percentrankLookback(...)) + 1} values, and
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
    * @see Core#rsi
    * @see Core#willr
    * @see Core#stddev
    */
   public OutRange percentrank( int startIdx,
                                int endIdx,
                                double inReal[],
                                int optInTimePeriod,
                                double outReal[] )
   {
      requireIndexRange("PERCENTRANK", startIdx, endIdx);
      int guardStart = clampedStart("PERCENTRANK", startIdx, percentrankLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("PERCENTRANK", "inReal", inReal, guardInLen);
      requireLength("PERCENTRANK", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = percentrankImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("PERCENTRANK", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Percent Rank: where the current value sits inside the distribution of the
    * values that came before it, as a percentage. Each bar is compared against
    * the {@code optInTimePeriod} values immediately preceding it — the current
    * bar is not part of its own comparison set — and the output is the share of
    * them it exceeds. 0 means the current value is at or below every one of
    * them, 100 means it is above all of them, 50 means it is above half. It is
    * a distribution-relative reading rather than a price-relative one: unlike
    * an oscillator built from ranges or averages, it says nothing about how far
    * the value moved, only how many of its recent predecessors it overtook.
    * That makes it flat-scaled across instruments and directly comparable
    * between them. It is best known as the third leg of Connors' ConnorsRSI,
    * applied there to one-day returns rather than to price.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/percentrank">ta-lib.org/functions/percentrank</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Ties are strict: a predecessor equal to the current value is not counted. A constant series therefore reports 0 on every bar. TradingView's {@code ta.percentrank} counts ties as well (less-than-or-equal), which reports 100 on that same series; Pine parity is a different function, not a variant of this one, and the two agree only on windows with no repeated values.</li>
    * <li>+0.0 and -0.0 compare equal, so a sign-only difference never contributes to the count.</li>
    * <li>Finite input is a precondition. A NaN in the window fails every comparison, so it silently lowers the rank instead of propagating: the output stays finite and no error is reported.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#percentrankLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/value series.
    * @param optInTimePeriod Number of preceding values the current value is
    *        ranked against (default 100; range 2..10000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal Percentage of the preceding window strictly below the
    *        current value, 0 to 100. Must hold at least
    *        {@code endIdx - max(startIdx, percentrankLookback(...)) + 1} values, and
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
    * @see Core#rsi
    * @see Core#willr
    * @see Core#stddev
    */
   public OutRange percentrank( int startIdx,
                                int endIdx,
                                float inReal[],
                                int optInTimePeriod,
                                double outReal[] )
   {
      requireIndexRange("PERCENTRANK", startIdx, endIdx);
      int guardStart = clampedStart("PERCENTRANK", startIdx, percentrankLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("PERCENTRANK", "inReal", inReal, guardInLen);
      requireLength("PERCENTRANK", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = percentrankImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("PERCENTRANK", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live PERCENTRANK stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#percentrank} over the same series.
    * Open with {@link Core#percentrankOpen}; there is no close — the handle is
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
   public static final class PercentrankStream {
      private int optInTimePeriod;
      private int winPos_i;
      private int winCap_i;
      private double[] win_i_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private PercentrankStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#percentrank} reports over the same bars: the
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
            throw failure("PERCENTRANK advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private PercentrankStream( PercentrankStream other ) {
         this.optInTimePeriod = other.optInTimePeriod;
         this.winPos_i = other.winPos_i;
         this.winCap_i = other.winCap_i;
         this.win_i_inReal = other.win_i_inReal.clone();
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
            throw failure("PERCENTRANK update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("PERCENTRANK update", "inReal");
         Core.percentrankStepImpl(this, inReal);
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
            throw nonFiniteBar("PERCENTRANK peek", "inReal");
         PercentrankStream sp = this;
         int i;
         int count;
         double current;
         double cur_outReal;
         int pkSlot0;
         double pkVal0;
         pkSlot0 = sp.winPos_i + sp.winCap_i;
         pkVal0 = inReal;
         current = inReal;
         count = 0;
         for( i = sp.optInTimePeriod; i >= 1; i -= 1 ) {
            if( ((sp.winPos_i + sp.winCap_i - i != pkSlot0) ? sp.win_i_inReal[sp.winPos_i + sp.winCap_i - i] : pkVal0) < current ) {
               count += 1;
            }
         }
         /* Divide, then scale. (count/N)*100 and 100*count/N are different
          * doubles and the reference implementations round the first way.
          */
         cur_outReal = (double)count / (double)sp.optInTimePeriod * 100.0;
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
       * on. Buffers are copied and sub-streams cloned recursively.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public PercentrankStream clone() {
         return new PercentrankStream(this);
      }
   }
   private static void percentrankStepImpl( PercentrankStream sp, double inReal )
   {
      int i;
      int count;
      double current;
      sp.win_i_inReal[sp.winPos_i + sp.winCap_i] = inReal;
      current = inReal;
      count = 0;
      for( i = sp.optInTimePeriod; i >= 1; i -= 1 ) {
         if( sp.win_i_inReal[sp.winPos_i + sp.winCap_i - i] < current ) {
            count += 1;
         }
      }
      /* Divide, then scale. (count/N)*100 and 100*count/N are different
       * doubles and the reference implementations round the first way.
       */
      sp.cur_outReal = (double)count / (double)sp.optInTimePeriod * 100.0;
      sp.win_i_inReal[sp.winPos_i] = inReal;
      sp.winPos_i = sp.winPos_i + 1;
      if( sp.winPos_i >= sp.winCap_i ) {
         sp.winPos_i = 0;
      }
   }
   private RetCode percentrankOpenImpl( PercentrankStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int today;
      int outIdx;
      int lookbackTotal;
      int i = 0;
      int count = 0;
      double current = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = percentrankLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      today = startIdx;
      while( today <= endIdx ) {
         current = inReal[today];
         count = 0;
         for( i = optInTimePeriod; i >= 1; i -= 1 ) {
            if( inReal[today - i] < current ) {
               count += 1;
            }
         }
         /* Divide, then scale. (count/N)*100 and 100*count/N are different
          * doubles and the reference implementations round the first way.
          */
         outReal[outIdx * outStride] = (double)count / (double)optInTimePeriod * 100.0;
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_i = (int)(optInTimePeriod + 1);
      if( cap_i < 1 || cap_i > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      double[] capWin_i_inReal = new double[2 * cap_i];
      System.arraycopy(inReal, historyLen - cap_i, capWin_i_inReal, 0, cap_i);
      sp.optInTimePeriod = optInTimePeriod;
      sp.winPos_i = 0;
      sp.winCap_i = cap_i;
      sp.win_i_inReal = capWin_i_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* percentrankOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   PercentrankStream percentrankOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      PercentrankStream sp = new PercentrankStream();
      RetCode retCode = percentrankOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("PERCENTRANK openAndFill", inReal.length, startIdx, percentrankLookback(optInTimePeriod));
      }
      throw streamFailure("PERCENTRANK openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind percentrankOpen (composition seam). */
   PercentrankStream percentrankOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      PercentrankStream sp = new PercentrankStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = percentrankOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("PERCENTRANK open", inReal.length, startIdx, percentrankLookback(optInTimePeriod));
      }
      throw streamFailure("PERCENTRANK open", retCode);
   }
   /**
    * Open a live PERCENTRANK stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#percentrank} at that bar.
    * <p>The history must hold at least {@code percentrankLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public PercentrankStream percentrankOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("PERCENTRANK open", "inReal", inReal);
      requireHistory("PERCENTRANK open", inReal.length);
      return percentrankOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#percentrankOpen} that also fills the output array(s) bit-identically
    * to {@link Core#percentrank} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link PercentrankStream#outRange()}.
    */
   public PercentrankStream percentrankOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("PERCENTRANK openAndFill", "inReal", inReal);
      requireHistory("PERCENTRANK openAndFill", inReal.length);
      int guardOutLen = openFillCount("PERCENTRANK openAndFill", inReal.length, percentrankLookback(optInTimePeriod));
      requireLength("PERCENTRANK openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("PERCENTRANK openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return percentrankOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
