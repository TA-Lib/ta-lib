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
 *  112826 MF,CC  Initial Version (#628).
 */

   /**
    * Number of leading input bars {@link Core#ulcerRoll} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Bars in the rolling high, and drawdowns in the mean
    *        (default 14; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int ulcerRollLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      return 2 * (optInTimePeriod - 1) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ulcerRoll}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Bars in the rolling high, and drawdowns in the mean
    *        (default 14; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int ulcerRollDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( ulcerRollLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode ulcerRollImpl( int startIdx,
                          int endIdx,
                          double inReal[],
                          int optInTimePeriod,
                          MInteger outBegIdx,
                          MInteger outNBElement,
                          double outReal[] )
   {
      double value = 0;
      double highest = 0;
      double tmp = 0;
      double drawdown = 0;
      double square = 0;
      double sumSq = 0;
      int outIdx = 0;
      int lookbackTotal = 0;
      int today = 0;
      int highestAge = 0;
      int i = 0;
      int j = 0;
      double[] sqDrawdown;
      int sqDrawdown_Idx = 0;
      int maxIdx_sqDrawdown = (30)-1;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = 2 * (optInTimePeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sqDrawdown = new double[optInTimePeriod];
      maxIdx_sqDrawdown = (optInTimePeriod)-1;
      sqDrawdown_Idx = 0;
      /* Start on the oldest bar of the first output's window. highestAge counts
       * the bars since the cached high; the value here has the first bar rescan.
       */
      today = startIdx - (optInTimePeriod - 1);
      highestAge = optInTimePeriod - 1;
      highest = 0.0;
      outIdx = 0;
      while( today <= endIdx ) {
         value = inReal[today];
         if( highestAge >= optInTimePeriod - 1 ) {
            highest = value;
            highestAge = 0;
            for( i = 0; i < optInTimePeriod; i += 1 ) {
               tmp = inReal[today - i];
               if( tmp > highest ) {
                  highest = tmp;
                  highestAge = i;
               }
            }
         } else if( value >= highest ) {
            highest = value;
            highestAge = 0;
         } else {
            highestAge += 1;
         }
         /* A zero high is a bar at its high: no drawdown. */
         square = 0.0;
         if( highest != 0.0 ) {
            drawdown = 100.0 * (value - highest) / highest;
            square = drawdown * drawdown;
         }
         if( today >= startIdx ) {
            /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
             * in slot order, makes the last bit of a value depend on startIdx.
             * The slot about to be stored is outside the window, so the sum
             * goes around it and ends on the new square.
             */
            sumSq = 0.0;
            for( j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1 ) {
               sumSq += sqDrawdown[j];
            }
            for( j = 0; j < sqDrawdown_Idx; j += 1 ) {
               sumSq += sqDrawdown[j];
            }
            sumSq += square;
            outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
         }
         sqDrawdown[sqDrawdown_Idx] = square;
         sqDrawdown_Idx++;
         if( sqDrawdown_Idx > maxIdx_sqDrawdown ) { sqDrawdown_Idx = 0; }
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode ulcerRollImpl( int startIdx,
                          int endIdx,
                          float inReal[],
                          int optInTimePeriod,
                          MInteger outBegIdx,
                          MInteger outNBElement,
                          double outReal[] )
   {
      double value = 0;
      double highest = 0;
      double tmp = 0;
      double drawdown = 0;
      double square = 0;
      double sumSq = 0;
      int outIdx = 0;
      int lookbackTotal = 0;
      int today = 0;
      int highestAge = 0;
      int i = 0;
      int j = 0;
      double[] sqDrawdown;
      int sqDrawdown_Idx = 0;
      int maxIdx_sqDrawdown = (30)-1;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = 2 * (optInTimePeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sqDrawdown = new double[optInTimePeriod];
      maxIdx_sqDrawdown = (optInTimePeriod)-1;
      sqDrawdown_Idx = 0;
      today = startIdx - (optInTimePeriod - 1);
      highestAge = optInTimePeriod - 1;
      highest = 0.0;
      outIdx = 0;
      while( today <= endIdx ) {
         value = (double)inReal[today];
         if( highestAge >= optInTimePeriod - 1 ) {
            highest = value;
            highestAge = 0;
            for( i = 0; i < optInTimePeriod; i += 1 ) {
               tmp = (double)inReal[today - i];
               if( tmp > highest ) {
                  highest = tmp;
                  highestAge = i;
               }
            }
         } else if( value >= highest ) {
            highest = value;
            highestAge = 0;
         } else {
            highestAge += 1;
         }
         square = 0.0;
         if( highest != 0.0 ) {
            drawdown = 100.0 * (value - highest) / highest;
            square = drawdown * drawdown;
         }
         if( today >= startIdx ) {
            sumSq = 0.0;
            for( j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1 ) {
               sumSq += sqDrawdown[j];
            }
            for( j = 0; j < sqDrawdown_Idx; j += 1 ) {
               sumSq += sqDrawdown[j];
            }
            sumSq += square;
            outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
         }
         sqDrawdown[sqDrawdown_Idx] = square;
         sqDrawdown_Idx++;
         if( sqDrawdown_Idx > maxIdx_sqDrawdown ) { sqDrawdown_Idx = 0; }
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * The Ulcer Index over a rolling high: the root mean square of the last N
    * percent drawdowns, each taken from the highest value of the N bars ending
    * there. It reads downside volatility only: 0 while the series keeps making
    * new highs, rising with the depth and the duration of declines; upside
    * swings do not count. The Ulcer Index is the denominator of the Martin
    * ratio (Ulcer Performance Index).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ulcer_roll">ta-lib.org/functions/ulcer_roll</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The high of each bar's window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a high near zero is a small divisor and the output can be very large; no error is returned.</li>
    * <li>The high rolls with each bar, the form StockCharts and TradingView publish: a drawdown is measured from a high up to N-1 bars before its own bar. In Peter Martin's original the high starts over at the first bar of each N-bar window, so a drawdown there is measured only from a high inside the window.</li>
    * <li>A drawdown reads the N-1 bars before its own and the mean spans N drawdowns, so the first value needs 2N-1 bars.</li>
    * <li>The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the high.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#ulcerRollLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price series.
    * @param optInTimePeriod Bars in the rolling high, and drawdowns in the mean
    *        (default 14; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal Root mean square of the percent drawdowns from the rolling
    *        high. Must hold at least
    *        {@code endIdx - max(startIdx, ulcerRollLookback(...)) + 1} values, and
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
    * @see Core#max
    * @see Core#stddev
    * @see Core#sortino
    */
   public OutRange ulcerRoll( int startIdx,
                              int endIdx,
                              double inReal[],
                              int optInTimePeriod,
                              double outReal[] )
   {
      requireIndexRange("ULCER_ROLL", startIdx, endIdx);
      int guardStart = clampedStart("ULCER_ROLL", startIdx, ulcerRollLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ULCER_ROLL", "inReal", inReal, guardInLen);
      requireLength("ULCER_ROLL", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = ulcerRollImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ULCER_ROLL", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * The Ulcer Index over a rolling high: the root mean square of the last N
    * percent drawdowns, each taken from the highest value of the N bars ending
    * there. It reads downside volatility only: 0 while the series keeps making
    * new highs, rising with the depth and the duration of declines; upside
    * swings do not count. The Ulcer Index is the denominator of the Martin
    * ratio (Ulcer Performance Index).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ulcer_roll">ta-lib.org/functions/ulcer_roll</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The high of each bar's window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a high near zero is a small divisor and the output can be very large; no error is returned.</li>
    * <li>The high rolls with each bar, the form StockCharts and TradingView publish: a drawdown is measured from a high up to N-1 bars before its own bar. In Peter Martin's original the high starts over at the first bar of each N-bar window, so a drawdown there is measured only from a high inside the window.</li>
    * <li>A drawdown reads the N-1 bars before its own and the mean spans N drawdowns, so the first value needs 2N-1 bars.</li>
    * <li>The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the high.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#ulcerRollLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price series.
    * @param optInTimePeriod Bars in the rolling high, and drawdowns in the mean
    *        (default 14; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal Root mean square of the percent drawdowns from the rolling
    *        high. Must hold at least
    *        {@code endIdx - max(startIdx, ulcerRollLookback(...)) + 1} values, and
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
    * @see Core#max
    * @see Core#stddev
    * @see Core#sortino
    */
   public OutRange ulcerRoll( int startIdx,
                              int endIdx,
                              float inReal[],
                              int optInTimePeriod,
                              double outReal[] )
   {
      requireIndexRange("ULCER_ROLL", startIdx, endIdx);
      int guardStart = clampedStart("ULCER_ROLL", startIdx, ulcerRollLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ULCER_ROLL", "inReal", inReal, guardInLen);
      requireLength("ULCER_ROLL", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = ulcerRollImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ULCER_ROLL", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ULCER_ROLL stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ulcerRoll} over the same series.
    * Open with {@link Core#ulcerRollOpen}; there is no close — the handle is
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
   public static final class UlcerRollStream {
      private Core core;
      private int optInTimePeriod;
      private double highest;
      private int highestAge;
      private int sqDrawdown_Idx;
      private int maxIdx_sqDrawdown;
      private int winPos_i;
      private int winCap_i;
      private double[] win_i_inReal;
      private int cbSize_sqDrawdown;
      private double[] cb_sqDrawdown;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private UlcerRollStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ulcerRoll} reports over the same bars: the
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
            throw failure("ULCER_ROLL advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private UlcerRollStream( UlcerRollStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.highest = other.highest;
         this.highestAge = other.highestAge;
         this.sqDrawdown_Idx = other.sqDrawdown_Idx;
         this.maxIdx_sqDrawdown = other.maxIdx_sqDrawdown;
         this.winPos_i = other.winPos_i;
         this.winCap_i = other.winCap_i;
         this.win_i_inReal = other.win_i_inReal.clone();
         this.cbSize_sqDrawdown = other.cbSize_sqDrawdown;
         this.cb_sqDrawdown = other.cb_sqDrawdown.clone();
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
            throw failure("ULCER_ROLL update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("ULCER_ROLL update", "inReal");
         core.ulcerRollStepImpl(this, inReal);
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
            throw nonFiniteBar("ULCER_ROLL peek", "inReal");
         UlcerRollStream sp = this;
         double value = 0.0;
         double tmp = 0.0;
         double drawdown = 0.0;
         double square = 0.0;
         double sumSq = 0.0;
         int i = 0;
         int j = 0;
         double cur_outReal = 0.0;
         double highest = sp.highest;
         int highestAge = sp.highestAge;
         int pkSlot0 = -1;
         double pkVal0 = 0.0;
         pkSlot0 = sp.winPos_i;
         pkVal0 = inReal;
         value = inReal;
         if( highestAge >= sp.optInTimePeriod - 1 ) {
            highest = value;
            highestAge = 0;
            for( i = 0; i < sp.optInTimePeriod; i += 1 ) {
               tmp = (((sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i) != pkSlot0) ? sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i] : pkVal0;
               if( tmp > highest ) {
                  highest = tmp;
                  highestAge = i;
               }
            }
         } else if( value >= highest ) {
            highest = value;
            highestAge = 0;
         } else {
            highestAge += 1;
         }
         /* A zero high is a bar at its high: no drawdown. */
         square = 0.0;
         if( highest != 0.0 ) {
            drawdown = 100.0 * (value - highest) / highest;
            square = drawdown * drawdown;
         }
         /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
          * in slot order, makes the last bit of a value depend on startIdx.
          * The slot about to be stored is outside the window, so the sum
          * goes around it and ends on the new square.
          */
         sumSq = 0.0;
         for( j = sp.sqDrawdown_Idx + 1; j < sp.optInTimePeriod; j += 1 ) {
            sumSq += sp.cb_sqDrawdown[j];
         }
         for( j = 0; j < sp.sqDrawdown_Idx; j += 1 ) {
            sumSq += sp.cb_sqDrawdown[j];
         }
         sumSq += square;
         cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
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
      public UlcerRollStream clone() {
         return new UlcerRollStream(this);
      }
   }
   private void ulcerRollStepImpl( UlcerRollStream sp, double inReal )
   {
      double value = 0.0;
      double tmp = 0.0;
      double drawdown = 0.0;
      double square = 0.0;
      double sumSq = 0.0;
      int i = 0;
      int j = 0;
      sp.win_i_inReal[sp.winPos_i] = inReal;
      value = inReal;
      if( sp.highestAge >= sp.optInTimePeriod - 1 ) {
         sp.highest = value;
         sp.highestAge = 0;
         for( i = 0; i < sp.optInTimePeriod; i += 1 ) {
            tmp = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
            if( tmp > sp.highest ) {
               sp.highest = tmp;
               sp.highestAge = i;
            }
         }
      } else if( value >= sp.highest ) {
         sp.highest = value;
         sp.highestAge = 0;
      } else {
         sp.highestAge += 1;
      }
      /* A zero high is a bar at its high: no drawdown. */
      square = 0.0;
      if( sp.highest != 0.0 ) {
         drawdown = 100.0 * (value - sp.highest) / sp.highest;
         square = drawdown * drawdown;
      }
      /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
       * in slot order, makes the last bit of a value depend on startIdx.
       * The slot about to be stored is outside the window, so the sum
       * goes around it and ends on the new square.
       */
      sumSq = 0.0;
      for( j = sp.sqDrawdown_Idx + 1; j < sp.optInTimePeriod; j += 1 ) {
         sumSq += sp.cb_sqDrawdown[j];
      }
      for( j = 0; j < sp.sqDrawdown_Idx; j += 1 ) {
         sumSq += sp.cb_sqDrawdown[j];
      }
      sumSq += square;
      sp.cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
      sp.cb_sqDrawdown[sp.sqDrawdown_Idx] = square;
      sp.sqDrawdown_Idx = sp.sqDrawdown_Idx + 1;
      if( sp.sqDrawdown_Idx > sp.maxIdx_sqDrawdown ) {
         sp.sqDrawdown_Idx = 0;
      }
      sp.winPos_i = sp.winPos_i + 1;
      if( sp.winPos_i >= sp.winCap_i ) {
         sp.winPos_i = 0;
      }
   }
   private RetCode ulcerRollOpenImpl( UlcerRollStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double value = 0;
      double highest = 0;
      double tmp = 0;
      double drawdown = 0;
      double square = 0;
      double sumSq = 0;
      int outIdx = 0;
      int lookbackTotal = 0;
      int today = 0;
      int highestAge = 0;
      int i = 0;
      int j = 0;
      double[] sqDrawdown;
      int sqDrawdown_Idx = 0;
      int maxIdx_sqDrawdown = (30)-1;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackTotal = 2 * (optInTimePeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sqDrawdown = new double[optInTimePeriod];
      maxIdx_sqDrawdown = (optInTimePeriod)-1;
      sqDrawdown_Idx = 0;
      /* Start on the oldest bar of the first output's window. highestAge counts
       * the bars since the cached high; the value here has the first bar rescan.
       */
      today = startIdx - (optInTimePeriod - 1);
      highestAge = optInTimePeriod - 1;
      highest = 0.0;
      outIdx = 0;
      while( today <= endIdx ) {
         value = inReal[today];
         if( highestAge >= optInTimePeriod - 1 ) {
            highest = value;
            highestAge = 0;
            for( i = 0; i < optInTimePeriod; i += 1 ) {
               tmp = inReal[today - i];
               if( tmp > highest ) {
                  highest = tmp;
                  highestAge = i;
               }
            }
         } else if( value >= highest ) {
            highest = value;
            highestAge = 0;
         } else {
            highestAge += 1;
         }
         /* A zero high is a bar at its high: no drawdown. */
         square = 0.0;
         if( highest != 0.0 ) {
            drawdown = 100.0 * (value - highest) / highest;
            square = drawdown * drawdown;
         }
         if( today >= startIdx ) {
            /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
             * in slot order, makes the last bit of a value depend on startIdx.
             * The slot about to be stored is outside the window, so the sum
             * goes around it and ends on the new square.
             */
            sumSq = 0.0;
            for( j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1 ) {
               sumSq += sqDrawdown[j];
            }
            for( j = 0; j < sqDrawdown_Idx; j += 1 ) {
               sumSq += sqDrawdown[j];
            }
            sumSq += square;
            outReal[outIdx++ * outStride] = Math.sqrt(sumSq / optInTimePeriod);
         }
         sqDrawdown[sqDrawdown_Idx] = square;
         sqDrawdown_Idx++;
         if( sqDrawdown_Idx > maxIdx_sqDrawdown ) { sqDrawdown_Idx = 0; }
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_i = (int)(optInTimePeriod);
      if( cap_i < 1 || cap_i > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      double[] capWin_i_inReal = new double[cap_i];
      System.arraycopy(inReal, historyLen - cap_i, capWin_i_inReal, 0, cap_i);
      int capCb_sqDrawdown = maxIdx_sqDrawdown + 1;
      if( capCb_sqDrawdown > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.highest = highest;
      sp.highestAge = highestAge;
      sp.sqDrawdown_Idx = sqDrawdown_Idx;
      sp.maxIdx_sqDrawdown = maxIdx_sqDrawdown;
      sp.winPos_i = 0;
      sp.winCap_i = cap_i;
      sp.win_i_inReal = capWin_i_inReal;
      sp.cbSize_sqDrawdown = capCb_sqDrawdown;
      sp.cb_sqDrawdown = sqDrawdown;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* ulcerRollOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   UlcerRollStream ulcerRollOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      UlcerRollStream sp = new UlcerRollStream(this);
      RetCode retCode = ulcerRollOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ULCER_ROLL openAndFill", inReal.length, startIdx, ulcerRollLookback(optInTimePeriod));
      }
      throw streamFailure("ULCER_ROLL openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind ulcerRollOpen (composition seam). */
   UlcerRollStream ulcerRollOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      UlcerRollStream sp = new UlcerRollStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = ulcerRollOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ULCER_ROLL open", inReal.length, startIdx, ulcerRollLookback(optInTimePeriod));
      }
      throw streamFailure("ULCER_ROLL open", retCode);
   }
   /**
    * Open a live ULCER_ROLL stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ulcerRoll} at that bar.
    * <p>The history must hold at least {@code ulcerRollLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public UlcerRollStream ulcerRollOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("ULCER_ROLL open", "inReal", inReal);
      requireHistory("ULCER_ROLL open", inReal.length);
      return ulcerRollOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#ulcerRollOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ulcerRoll} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link UlcerRollStream#outRange()}.
    */
   public UlcerRollStream ulcerRollOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("ULCER_ROLL openAndFill", "inReal", inReal);
      requireHistory("ULCER_ROLL openAndFill", inReal.length);
      int guardOutLen = openFillCount("ULCER_ROLL openAndFill", inReal.length, ulcerRollLookback(optInTimePeriod));
      requireLength("ULCER_ROLL openAndFill", "outReal", outReal, guardOutLen);
      if( (Object)outReal == (Object)inReal ) {
         throw streamFailure("ULCER_ROLL openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return ulcerRollOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
