/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JK       John Kingola
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120526 JK     Initial Version (#666).
 */

   /**
    * Number of leading input bars {@link Core#maxdd} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int maxddLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#maxdd}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int maxddDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( maxddLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode maxddImpl( int startIdx,
                      int endIdx,
                      double inReal[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      int lookback;
      int today;
      int outIdx;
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
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      outIdx = 0;
      today = startIdx;
      /* Each window is scanned afresh, oldest bar first, so a value does not
       * depend on startIdx.
       */
      while( today <= endIdx ) {
         double peak;
         double value;
         double drawdown;
         double maxDrawdown;
         int i;
         peak = 0.0;
         maxDrawdown = 0.0;
         for( i = optInTimePeriod; i-- != 0;  ) {
            value = inReal[today - i];
            if( i == optInTimePeriod - 1 || value > peak ) {
               peak = value;
            } else if( peak != 0.0 ) {
               drawdown = (peak - value) / peak;
               if( drawdown > maxDrawdown ) {
                  maxDrawdown = drawdown;
               }
            }
         }
         outReal[outIdx++] = 100.0 * maxDrawdown;
         today += 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode maxddImpl( int startIdx,
                      int endIdx,
                      float inReal[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      int lookback;
      int today;
      int outIdx;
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
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      outIdx = 0;
      today = startIdx;
      while( today <= endIdx ) {
         double peak;
         double value;
         double drawdown;
         double maxDrawdown;
         int i;
         peak = 0.0;
         maxDrawdown = 0.0;
         for( i = optInTimePeriod; i-- != 0;  ) {
            value = (double)inReal[today - i];
            if( i == optInTimePeriod - 1 || value > peak ) {
               peak = value;
            } else if( peak != 0.0 ) {
               drawdown = (peak - value) / peak;
               if( drawdown > maxDrawdown ) {
                  maxDrawdown = drawdown;
               }
            }
         }
         outReal[outIdx++] = 100.0 * maxDrawdown;
         today += 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * The largest percent decline from a running peak to a later value within
    * each N-bar window. It reads the worst loss an investor holding through the
    * window would have sat on: 0 while every bar is a new high, and larger as
    * the deepest fall grows; recoveries after the trough do not reduce it. A
    * standard risk statistic of fund and strategy reporting, and the
    * denominator of the Calmar ratio.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/maxdd">ta-lib.org/functions/maxdd</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.</li>
    * <li>The peak starts over at the first bar of each window, so the first value needs N bars and a fall from a high before the window does not count.</li>
    * <li>A period equal to the series length gives, at the last bar, the whole-sample maximum drawdown other libraries report.</li>
    * <li>The result is a percent, from 0 to 100 on positive input: 25 is a fall of a quarter from the peak.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#maxddLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price or equity series.
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Largest percent drawdown from the window's running peak.
    *        Must hold at least {@code endIdx - max(startIdx, maxddLookback(...)) + 1}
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
    * @see Core#ulcer
    * @see Core#max
    * @see Core#stddev
    */
   public OutRange maxdd( int startIdx,
                          int endIdx,
                          double inReal[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("MAXDD", startIdx, endIdx);
      int guardStart = clampedStart("MAXDD", startIdx, maxddLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MAXDD", "inReal", inReal, guardInLen);
      requireLength("MAXDD", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = maxddImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MAXDD", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * The largest percent decline from a running peak to a later value within
    * each N-bar window. It reads the worst loss an investor holding through the
    * window would have sat on: 0 while every bar is a new high, and larger as
    * the deepest fall grows; recoveries after the trough do not reduce it. A
    * standard risk statistic of fund and strategy reporting, and the
    * denominator of the Calmar ratio.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/maxdd">ta-lib.org/functions/maxdd</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.</li>
    * <li>The peak starts over at the first bar of each window, so the first value needs N bars and a fall from a high before the window does not count.</li>
    * <li>A period equal to the series length gives, at the last bar, the whole-sample maximum drawdown other libraries report.</li>
    * <li>The result is a percent, from 0 to 100 on positive input: 25 is a fall of a quarter from the peak.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#maxddLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price or equity series.
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Largest percent drawdown from the window's running peak.
    *        Must hold at least {@code endIdx - max(startIdx, maxddLookback(...)) + 1}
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
    * @see Core#ulcer
    * @see Core#max
    * @see Core#stddev
    */
   public OutRange maxdd( int startIdx,
                          int endIdx,
                          float inReal[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("MAXDD", startIdx, endIdx);
      int guardStart = clampedStart("MAXDD", startIdx, maxddLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MAXDD", "inReal", inReal, guardInLen);
      requireLength("MAXDD", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = maxddImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MAXDD", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MAXDD stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#maxdd} over the same series.
    * Open with {@link Core#maxddOpen}; there is no close — the handle is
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
   public static final class MaxddStream {
      private Core core;
      private int optInTimePeriod;
      private int winPos_i;
      private int winCap_i;
      private double[] win_i_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private MaxddStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#maxdd} reports over the same bars: the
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
            throw failure("MAXDD advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private MaxddStream( MaxddStream other ) {
         this.core = other.core;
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
            throw failure("MAXDD update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MAXDD update", "inReal");
         core.maxddStepImpl(this, inReal);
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
            throw nonFiniteBar("MAXDD peek", "inReal");
         MaxddStream sp = this;
         double peak;
         double value;
         double drawdown;
         double maxDrawdown;
         int i;
         double cur_outReal;
         int pkSlot0;
         double pkVal0;
         int pkIdx0;
         pkSlot0 = sp.winPos_i;
         pkVal0 = inReal;
         peak = 0.0;
         maxDrawdown = 0.0;
         for( i = sp.optInTimePeriod; i-- != 0;  ) {
            pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
            value = (pkIdx0 != pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
            if( i == sp.optInTimePeriod - 1 || value > peak ) {
               peak = value;
            } else if( peak != 0.0 ) {
               drawdown = (peak - value) / peak;
               if( drawdown > maxDrawdown ) {
                  maxDrawdown = drawdown;
               }
            }
         }
         cur_outReal = 100.0 * maxDrawdown;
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
      public MaxddStream clone() {
         return new MaxddStream(this);
      }
   }
   private void maxddStepImpl( MaxddStream sp, double inReal )
   {
      double peak;
      double value;
      double drawdown;
      double maxDrawdown;
      int i;
      sp.win_i_inReal[sp.winPos_i] = inReal;
      peak = 0.0;
      maxDrawdown = 0.0;
      for( i = sp.optInTimePeriod; i-- != 0;  ) {
         value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
         if( i == sp.optInTimePeriod - 1 || value > peak ) {
            peak = value;
         } else if( peak != 0.0 ) {
            drawdown = (peak - value) / peak;
            if( drawdown > maxDrawdown ) {
               maxDrawdown = drawdown;
            }
         }
      }
      sp.cur_outReal = 100.0 * maxDrawdown;
      sp.winPos_i = sp.winPos_i + 1;
      if( sp.winPos_i >= sp.winCap_i ) {
         sp.winPos_i = 0;
      }
   }
   private RetCode maxddOpenImpl( MaxddStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int lookback;
      int today;
      int outIdx;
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
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      outIdx = 0;
      today = startIdx;
      /* Each window is scanned afresh, oldest bar first, so a value does not
       * depend on startIdx.
       */
      while( today <= endIdx ) {
         double peak;
         double value;
         double drawdown;
         double maxDrawdown;
         int i;
         peak = 0.0;
         maxDrawdown = 0.0;
         for( i = optInTimePeriod; i-- != 0;  ) {
            value = inReal[today - i];
            if( i == optInTimePeriod - 1 || value > peak ) {
               peak = value;
            } else if( peak != 0.0 ) {
               drawdown = (peak - value) / peak;
               if( drawdown > maxDrawdown ) {
                  maxDrawdown = drawdown;
               }
            }
         }
         outReal[outIdx++ * outStride] = 100.0 * maxDrawdown;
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
   /* maxddOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MaxddStream maxddOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      MaxddStream sp = new MaxddStream(this);
      RetCode retCode = maxddOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MAXDD openAndFill", inReal.length, startIdx, maxddLookback(optInTimePeriod));
      }
      throw streamFailure("MAXDD openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind maxddOpen (composition seam). */
   MaxddStream maxddOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      MaxddStream sp = new MaxddStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = maxddOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MAXDD open", inReal.length, startIdx, maxddLookback(optInTimePeriod));
      }
      throw streamFailure("MAXDD open", retCode);
   }
   /**
    * Open a live MAXDD stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#maxdd} at that bar.
    * <p>The history must hold at least {@code maxddLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MaxddStream maxddOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("MAXDD open", "inReal", inReal);
      requireHistory("MAXDD open", inReal.length);
      return maxddOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#maxddOpen} that also fills the output array(s) bit-identically
    * to {@link Core#maxdd} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MaxddStream#outRange()}.
    */
   public MaxddStream maxddOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("MAXDD openAndFill", "inReal", inReal);
      requireHistory("MAXDD openAndFill", inReal.length);
      int guardOutLen = openFillCount("MAXDD openAndFill", inReal.length, maxddLookback(optInTimePeriod));
      requireLength("MAXDD openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("MAXDD openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return maxddOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
