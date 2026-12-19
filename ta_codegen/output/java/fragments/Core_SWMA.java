/* Symmetrically Weighted Moving Average: the four-bar smoother with
 * weights 1, 2, 2, 1 that John F. Ehlers uses ahead of his oscillators
 * ("RSI Smoothing", MESA Software, 2001; "Relative Vigor Index",
 * Technical Analysis of Stocks & Commodities, January 2002).
 *
 * List of contributors:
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
 *  121926 MF,CC  First version (issue #740).
 */

   /**
    * Number of leading input bars {@link Core#swma} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int swmaLookback( )
   {
      return 3 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#swma}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int swmaDisplayShift( int outputIdx )
   {
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode swmaImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      int inIdx;
      int outIdx;
      double anchor;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( startIdx < 3 ) {
         startIdx = 3;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Summing the differences from one bar of the window, rather than
       * the four weighted bars, returns a flat window exactly. Keep that form.
       */
      outIdx = 0;
      inIdx = startIdx;
      while( inIdx <= endIdx ) {
         anchor = inReal[inIdx - 1];
         outReal[outIdx++] = anchor + (Math.fma(2.0, inReal[inIdx - 2] - anchor, inReal[inIdx - 3] - anchor + (inReal[inIdx] - anchor))) / 6.0;
         inIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode swmaImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      int inIdx;
      int outIdx;
      double anchor;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( startIdx < 3 ) {
         startIdx = 3;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      inIdx = startIdx;
      while( inIdx <= endIdx ) {
         anchor = (double)inReal[inIdx - 1];
         outReal[outIdx++] = anchor + (Math.fma(2.0, (double)inReal[inIdx - 2] - anchor, (double)inReal[inIdx - 3] - anchor + ((double)inReal[inIdx] - anchor))) / 6.0;
         inIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Symmetrically Weighted Moving Average: a fixed four-bar smoother that
    * weights the two middle bars twice as much as the two outer ones. It has no
    * period. John Ehlers uses it as a pre-smoother inside his oscillators
    * rather than as a trend line of its own: it removes the two-bar and
    * three-bar cycles completely, the fastest noise in a series, for only one
    * and a half bars of lag. Apply it to the series an indicator is built from,
    * or to the indicator's own output to draw a signal line. Smoothing a
    * numerator and a denominator with it delays both equally, so their ratio
    * stays aligned. His Relative Vigor Index smooths close minus open and high
    * minus low with it before summing each, then smooths the index again for
    * the signal line.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/swma">ta-lib.org/functions/swma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The weights are those of {@code TRIMA} at a period of 4, so the two agree to rounding.</li>
    * <li>This is TradingView's {@code ta.swma}.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#swmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Data to smooth.
    * @param outReal Smoothed series. Must hold at least
    *        {@code endIdx - max(startIdx, swmaLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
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
    * @see Core#trima
    * @see Core#wma
    * @see Core#sma
    */
   public OutRange swma( int startIdx,
                         int endIdx,
                         double inReal[],
                         double outReal[] )
   {
      requireIndexRange("SWMA", startIdx, endIdx);
      int guardStart = clampedStart("SWMA", startIdx, swmaLookback());
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("SWMA", "inReal", inReal, guardInLen);
      requireLength("SWMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = swmaImpl(startIdx, endIdx, inReal, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("SWMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Symmetrically Weighted Moving Average: a fixed four-bar smoother that
    * weights the two middle bars twice as much as the two outer ones. It has no
    * period. John Ehlers uses it as a pre-smoother inside his oscillators
    * rather than as a trend line of its own: it removes the two-bar and
    * three-bar cycles completely, the fastest noise in a series, for only one
    * and a half bars of lag. Apply it to the series an indicator is built from,
    * or to the indicator's own output to draw a signal line. Smoothing a
    * numerator and a denominator with it delays both equally, so their ratio
    * stays aligned. His Relative Vigor Index smooths close minus open and high
    * minus low with it before summing each, then smooths the index again for
    * the signal line.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/swma">ta-lib.org/functions/swma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The weights are those of {@code TRIMA} at a period of 4, so the two agree to rounding.</li>
    * <li>This is TradingView's {@code ta.swma}.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#swmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Data to smooth.
    * @param outReal Smoothed series. Must hold at least
    *        {@code endIdx - max(startIdx, swmaLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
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
    * @see Core#trima
    * @see Core#wma
    * @see Core#sma
    */
   public OutRange swma( int startIdx,
                         int endIdx,
                         float inReal[],
                         double outReal[] )
   {
      requireIndexRange("SWMA", startIdx, endIdx);
      int guardStart = clampedStart("SWMA", startIdx, swmaLookback());
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("SWMA", "inReal", inReal, guardInLen);
      requireLength("SWMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = swmaImpl(startIdx, endIdx, inReal, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("SWMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live SWMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#swma} over the same series.
    * Open with {@link Core#swmaOpen}; there is no close — the handle is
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
   public static final class SwmaStream {
      private Core core;
      private double lag1_inReal;
      private double lag2_inReal;
      private double lag3_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private SwmaStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#swma} reports over the same bars: the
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
            throw failure("SWMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private SwmaStream( SwmaStream other ) {
         this.core = other.core;
         this.lag1_inReal = other.lag1_inReal;
         this.lag2_inReal = other.lag2_inReal;
         this.lag3_inReal = other.lag3_inReal;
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
            throw failure("SWMA update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("SWMA update", "inReal");
         core.swmaStepImpl(this, inReal);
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
            throw nonFiniteBar("SWMA peek", "inReal");
         SwmaStream sp = this;
         double anchor;
         double cur_outReal;
         anchor = sp.lag1_inReal;
         cur_outReal = anchor + (Math.fma(2.0, sp.lag2_inReal - anchor, sp.lag3_inReal - anchor + (inReal - anchor))) / 6.0;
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
      public SwmaStream clone() {
         return new SwmaStream(this);
      }
   }
   private void swmaStepImpl( SwmaStream sp, double inReal )
   {
      double anchor;
      anchor = sp.lag1_inReal;
      sp.cur_outReal = anchor + (Math.fma(2.0, sp.lag2_inReal - anchor, sp.lag3_inReal - anchor + (inReal - anchor))) / 6.0;
      sp.lag3_inReal = sp.lag2_inReal;
      sp.lag2_inReal = sp.lag1_inReal;
      sp.lag1_inReal = inReal;
   }
   private RetCode swmaOpenImpl( SwmaStream sp, double inReal[], int startIdx, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int inIdx;
      int outIdx;
      double anchor = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( startIdx < 3 ) {
         startIdx = 3;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Summing the differences from one bar of the window, rather than
       * the four weighted bars, returns a flat window exactly. Keep that form.
       */
      outIdx = 0;
      inIdx = startIdx;
      while( inIdx <= endIdx ) {
         anchor = inReal[inIdx - 1];
         outReal[outIdx++ * outStride] = anchor + (Math.fma(2.0, inReal[inIdx - 2] - anchor, inReal[inIdx - 3] - anchor + (inReal[inIdx] - anchor))) / 6.0;
         inIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      sp.lag1_inReal = inReal[historyLen - 1];
      sp.lag2_inReal = inReal[historyLen - 2];
      sp.lag3_inReal = inReal[historyLen - 3];
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* swmaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   SwmaStream swmaOpenAndFillInternal( double inReal[], int startIdx, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      SwmaStream sp = new SwmaStream(this);
      RetCode retCode = swmaOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("SWMA openAndFill", inReal.length, startIdx, swmaLookback());
      }
      throw streamFailure("SWMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind swmaOpen (composition seam). */
   SwmaStream swmaOpenInternal( double inReal[], int startIdx )
   {
      SwmaStream sp = new SwmaStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = swmaOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("SWMA open", inReal.length, startIdx, swmaLookback());
      }
      throw streamFailure("SWMA open", retCode);
   }
   /**
    * Open a live SWMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#swma} at that bar.
    * <p>The history must hold at least {@code swmaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public SwmaStream swmaOpen( double inReal[] )
   {
      requireArgument("SWMA open", "inReal", inReal);
      requireHistory("SWMA open", inReal.length);
      return swmaOpenInternal(inReal, 0);
   }
   /**
    * {@link Core#swmaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#swma} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link SwmaStream#outRange()}.
    */
   public SwmaStream swmaOpenAndFill( double inReal[], double outReal[] )
   {
      requireArgument("SWMA openAndFill", "inReal", inReal);
      requireHistory("SWMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("SWMA openAndFill", inReal.length, swmaLookback());
      requireLength("SWMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("SWMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return swmaOpenAndFillInternal(inReal, 0, outBegIdx, outNBElement, outReal);
   }
