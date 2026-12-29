/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AB       Anatoliy Belsky
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090812 AB     Initial Version
 *  111726 MF,CC  Bind the window mean once per bar, before the deviation loop.
 *  122926 MF,CC  #780 Batch sums four windows a pass. Bit-identical.
 */

/* Using avgdev_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

   /**
    * Number of leading input bars {@link Core#avgdev} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Window length (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int avgdevLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#avgdev}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Window length (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int avgdevDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( avgdevLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode avgdevImpl( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      int today;
      int outIdx;
      int lookback;
      int oldest;
      int i;
      int b;
      double v;
      double periodReal;
      double s0;
      double s1;
      double s2;
      double s3;
      double m0;
      double m1;
      double m2;
      double m3;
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
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      periodReal = (double)optInTimePeriod;
      outIdx = 0;
      today = startIdx;
      /* 4 bars per pass, each with its own sums taken in the same order as the
       * base, newest bar first: the same bits. The 4 windows share all but 3 bars
       * at each end, and the shared bars are read once: indexed per window, gcc
       * carries the loads between iterations and loses the vectors.
       * Every window of a pass is read before any of its outputs is written, so
       * outReal may alias inReal.
       */
      while( optInTimePeriod >= 4 && today + 3 <= endIdx ) {
         oldest = today - lookback + 3;
         s0 = 0.0;
         s1 = 0.0;
         s2 = 0.0;
         s3 = 0.0;
         s1 += inReal[today + 1];
         s2 += inReal[today + 2];
         s2 += inReal[today + 1];
         s3 += inReal[today + 3];
         s3 += inReal[today + 2];
         s3 += inReal[today + 1];
         for( b = today; b >= oldest; b -= 1 ) {
            v = inReal[b];
            s0 += v;
            s1 += v;
            s2 += v;
            s3 += v;
         }
         s0 += inReal[oldest - 1];
         s0 += inReal[oldest - 2];
         s0 += inReal[oldest - 3];
         s1 += inReal[oldest - 1];
         s1 += inReal[oldest - 2];
         s2 += inReal[oldest - 1];
         m0 = s0 / periodReal;
         m1 = s1 / periodReal;
         m2 = s2 / periodReal;
         m3 = s3 / periodReal;
         s0 = 0.0;
         s1 = 0.0;
         s2 = 0.0;
         s3 = 0.0;
         s1 += Math.abs(inReal[today + 1] - m1);
         s2 += Math.abs(inReal[today + 2] - m2);
         s2 += Math.abs(inReal[today + 1] - m2);
         s3 += Math.abs(inReal[today + 3] - m3);
         s3 += Math.abs(inReal[today + 2] - m3);
         s3 += Math.abs(inReal[today + 1] - m3);
         for( b = today; b >= oldest; b -= 1 ) {
            v = inReal[b];
            s0 += Math.abs(v - m0);
            s1 += Math.abs(v - m1);
            s2 += Math.abs(v - m2);
            s3 += Math.abs(v - m3);
         }
         s0 += Math.abs(inReal[oldest - 1] - m0);
         s0 += Math.abs(inReal[oldest - 2] - m0);
         s0 += Math.abs(inReal[oldest - 3] - m0);
         s1 += Math.abs(inReal[oldest - 1] - m1);
         s1 += Math.abs(inReal[oldest - 2] - m1);
         s2 += Math.abs(inReal[oldest - 1] - m2);
         outReal[outIdx] = s0 / periodReal;
         outReal[outIdx + 1] = s1 / periodReal;
         outReal[outIdx + 2] = s2 / periodReal;
         outReal[outIdx + 3] = s3 / periodReal;
         outIdx += 4;
         today += 4;
      }
      while( today <= endIdx ) {
         s0 = 0.0;
         for( i = 0; i < optInTimePeriod; i += 1 ) {
            s0 += inReal[today - i];
         }
         m0 = s0 / periodReal;
         s0 = 0.0;
         for( i = 0; i < optInTimePeriod; i += 1 ) {
            s0 += Math.abs(inReal[today - i] - m0);
         }
         outReal[outIdx] = s0 / periodReal;
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode avgdevImpl( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      int today;
      int outIdx;
      int lookback;
      int oldest;
      int i;
      int b;
      double v;
      double periodReal;
      double s0;
      double s1;
      double s2;
      double s3;
      double m0;
      double m1;
      double m2;
      double m3;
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
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      periodReal = (double)optInTimePeriod;
      outIdx = 0;
      today = startIdx;
      while( optInTimePeriod >= 4 && today + 3 <= endIdx ) {
         oldest = today - lookback + 3;
         s0 = 0.0;
         s1 = 0.0;
         s2 = 0.0;
         s3 = 0.0;
         s1 += (double)inReal[today + 1];
         s2 += (double)inReal[today + 2];
         s2 += (double)inReal[today + 1];
         s3 += (double)inReal[today + 3];
         s3 += (double)inReal[today + 2];
         s3 += (double)inReal[today + 1];
         for( b = today; b >= oldest; b -= 1 ) {
            v = (double)inReal[b];
            s0 += v;
            s1 += v;
            s2 += v;
            s3 += v;
         }
         s0 += (double)inReal[oldest - 1];
         s0 += (double)inReal[oldest - 2];
         s0 += (double)inReal[oldest - 3];
         s1 += (double)inReal[oldest - 1];
         s1 += (double)inReal[oldest - 2];
         s2 += (double)inReal[oldest - 1];
         m0 = s0 / periodReal;
         m1 = s1 / periodReal;
         m2 = s2 / periodReal;
         m3 = s3 / periodReal;
         s0 = 0.0;
         s1 = 0.0;
         s2 = 0.0;
         s3 = 0.0;
         s1 += Math.abs((double)inReal[today + 1] - m1);
         s2 += Math.abs((double)inReal[today + 2] - m2);
         s2 += Math.abs((double)inReal[today + 1] - m2);
         s3 += Math.abs((double)inReal[today + 3] - m3);
         s3 += Math.abs((double)inReal[today + 2] - m3);
         s3 += Math.abs((double)inReal[today + 1] - m3);
         for( b = today; b >= oldest; b -= 1 ) {
            v = (double)inReal[b];
            s0 += Math.abs(v - m0);
            s1 += Math.abs(v - m1);
            s2 += Math.abs(v - m2);
            s3 += Math.abs(v - m3);
         }
         s0 += Math.abs((double)inReal[oldest - 1] - m0);
         s0 += Math.abs((double)inReal[oldest - 2] - m0);
         s0 += Math.abs((double)inReal[oldest - 3] - m0);
         s1 += Math.abs((double)inReal[oldest - 1] - m1);
         s1 += Math.abs((double)inReal[oldest - 2] - m1);
         s2 += Math.abs((double)inReal[oldest - 1] - m2);
         outReal[outIdx] = s0 / periodReal;
         outReal[outIdx + 1] = s1 / periodReal;
         outReal[outIdx + 2] = s2 / periodReal;
         outReal[outIdx + 3] = s3 / periodReal;
         outIdx += 4;
         today += 4;
      }
      while( today <= endIdx ) {
         s0 = 0.0;
         for( i = 0; i < optInTimePeriod; i += 1 ) {
            s0 += (double)inReal[today - i];
         }
         m0 = s0 / periodReal;
         s0 = 0.0;
         for( i = 0; i < optInTimePeriod; i += 1 ) {
            s0 += Math.abs((double)inReal[today - i] - m0);
         }
         outReal[outIdx] = s0 / periodReal;
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Rolling average absolute deviation of a series from its own simple moving
    * average over the last N periods. Measures dispersion around the window
    * mean. Higher values indicate greater spread.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/avgdev">ta-lib.org/functions/avgdev</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#avgdevLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal source series.
    * @param optInTimePeriod Window length (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal mean absolute deviation over the window. Must hold at least
    *        {@code endIdx - max(startIdx, avgdevLookback(...)) + 1} values, and never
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
    * @see Core#stddev
    * @see Core#var
    * @see Core#sma
    */
   public OutRange avgdev( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("AVGDEV", startIdx, endIdx);
      int guardStart = clampedStart("AVGDEV", startIdx, avgdevLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("AVGDEV", "inReal", inReal, guardInLen);
      requireLength("AVGDEV", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = avgdevImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("AVGDEV", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Rolling average absolute deviation of a series from its own simple moving
    * average over the last N periods. Measures dispersion around the window
    * mean. Higher values indicate greater spread.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/avgdev">ta-lib.org/functions/avgdev</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#avgdevLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal source series.
    * @param optInTimePeriod Window length (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal mean absolute deviation over the window. Must hold at least
    *        {@code endIdx - max(startIdx, avgdevLookback(...)) + 1} values, and never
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
    * @see Core#stddev
    * @see Core#var
    * @see Core#sma
    */
   public OutRange avgdev( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("AVGDEV", startIdx, endIdx);
      int guardStart = clampedStart("AVGDEV", startIdx, avgdevLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("AVGDEV", "inReal", inReal, guardInLen);
      requireLength("AVGDEV", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = avgdevImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("AVGDEV", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live AVGDEV stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#avgdev} over the same series.
    * Open with {@link Core#avgdevOpen}; there is no close — the handle is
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
   public static final class AvgdevStream {
      private int optInTimePeriod;
      private int winPos_i;
      private int winCap_i;
      private double[] win_i_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private AvgdevStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#avgdev} reports over the same bars: the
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
            throw failure("AVGDEV advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private AvgdevStream( AvgdevStream other ) {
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
            throw failure("AVGDEV update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("AVGDEV update", "inReal");
         Core.avgdevStepImpl(this, inReal);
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
            throw nonFiniteBar("AVGDEV peek", "inReal");
         AvgdevStream sp = this;
         double todaySum;
         double todayMean;
         double todayDev;
         int i;
         double cur_outReal;
         int pkSlot0;
         double pkVal0;
         int pkIdx0;
         int pkIdx1;
         pkSlot0 = sp.winPos_i;
         pkVal0 = inReal;
         todaySum = 0.0;
         for( i = 0; i < sp.optInTimePeriod; i += 1 ) {
            pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
            todaySum += (pkIdx0 != pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
         }
         todayMean = todaySum / sp.optInTimePeriod;
         todayDev = 0.0;
         for( i = 0; i < sp.optInTimePeriod; i += 1 ) {
            pkIdx1 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
            todayDev += Math.abs(((pkIdx1 != pkSlot0) ? sp.win_i_inReal[pkIdx1] : pkVal0) - todayMean);
         }
         cur_outReal = todayDev / sp.optInTimePeriod;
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
      public AvgdevStream clone() {
         return new AvgdevStream(this);
      }
   }
   private static void avgdevStepImpl( AvgdevStream sp, double inReal )
   {
      double todaySum;
      double todayMean;
      double todayDev;
      int i;
      sp.win_i_inReal[sp.winPos_i] = inReal;
      todaySum = 0.0;
      for( i = 0; i < sp.optInTimePeriod; i += 1 ) {
         todaySum += sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
      }
      todayMean = todaySum / sp.optInTimePeriod;
      todayDev = 0.0;
      for( i = 0; i < sp.optInTimePeriod; i += 1 ) {
         todayDev += Math.abs(sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i] - todayMean);
      }
      sp.cur_outReal = todayDev / sp.optInTimePeriod;
      sp.winPos_i = sp.winPos_i + 1;
      if( sp.winPos_i >= sp.winCap_i ) {
         sp.winPos_i = 0;
      }
   }
   private RetCode avgdevOpenImpl( AvgdevStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int today;
      int outIdx;
      int lookback;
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
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      today = startIdx;
      /* Make sure there is still something to evaluate. */
      if( today > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Process the initial DM and TR */
      outBegIdx.value = today;
      outIdx = 0;
      while( today <= endIdx ) {
         double todaySum;
         double todayMean;
         double todayDev;
         int i;
         todaySum = 0.0;
         for( i = 0; i < optInTimePeriod; i += 1 ) {
            todaySum += inReal[today - i];
         }
         todayMean = todaySum / optInTimePeriod;
         todayDev = 0.0;
         for( i = 0; i < optInTimePeriod; i += 1 ) {
            todayDev += Math.abs(inReal[today - i] - todayMean);
         }
         outReal[outIdx * outStride] = todayDev / optInTimePeriod;
         outIdx += 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_i = (int)(optInTimePeriod);
      if( cap_i < 1 || cap_i > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      double[] capWin_i_inReal = new double[cap_i];
      System.arraycopy(inReal, historyLen - cap_i, capWin_i_inReal, 0, cap_i);
      sp.optInTimePeriod = optInTimePeriod;
      sp.winPos_i = 0;
      sp.winCap_i = cap_i;
      sp.win_i_inReal = capWin_i_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* avgdevOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   AvgdevStream avgdevOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      AvgdevStream sp = new AvgdevStream();
      RetCode retCode = avgdevOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("AVGDEV openAndFill", inReal.length, startIdx, avgdevLookback(optInTimePeriod));
      }
      throw streamFailure("AVGDEV openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind avgdevOpen (composition seam). */
   AvgdevStream avgdevOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      AvgdevStream sp = new AvgdevStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = avgdevOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("AVGDEV open", inReal.length, startIdx, avgdevLookback(optInTimePeriod));
      }
      throw streamFailure("AVGDEV open", retCode);
   }
   /**
    * Open a live AVGDEV stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#avgdev} at that bar.
    * <p>The history must hold at least {@code avgdevLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public AvgdevStream avgdevOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("AVGDEV open", "inReal", inReal);
      requireHistory("AVGDEV open", inReal.length);
      return avgdevOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#avgdevOpen} that also fills the output array(s) bit-identically
    * to {@link Core#avgdev} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link AvgdevStream#outRange()}.
    */
   public AvgdevStream avgdevOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("AVGDEV openAndFill", "inReal", inReal);
      requireHistory("AVGDEV openAndFill", inReal.length);
      int guardOutLen = openFillCount("AVGDEV openAndFill", inReal.length, avgdevLookback(optInTimePeriod));
      requireLength("AVGDEV openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("AVGDEV openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return avgdevOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
