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
 *  122226 MF,CC  First version (issue #751).
 */

   /**
    * Number of leading input bars {@link Core#uniosc} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    * <p>This function is recursive, so the result also includes this
    * {@code Core}'s unstable-period setting — which is why it is an instance
    * method.
    *
    * @param optInTimePeriod Band edge: the SuperSmoother's critical period. A
    *        larger value follows slower cycles (default 20; range 2..2000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int unioscLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 2000 ) {
         return -1;
      }
      int structural;
      /* SSF's count for the smoother, plus the two bars of the difference. The
       * first step from the zero state is its own peak, a reading of 1 or -1
       * whatever its size, and is withheld.
       *
       * Auto: a measurement, not a bound. The smoother forgets its start at SSF's
       * 7P/31 bars an e-fold. The peaks of two starts then differ until a bar sets
       * a new one above both, and until that they decay together: 150 bars is what
       * 0.991 takes to bring a peak 3.9 times too high back down. A quiet stretch
       * after a larger move outlasts any count.
       */
      structural = optInTimePeriod - 1;
      if( structural < 3 ) {
         structural = 3;
      }
      return structural + 2 + this.unstableCount(FuncUnstId.UNIOSC.ordinal(), (7 * (10 + 5) * optInTimePeriod + 30) / 31 + 150, (7 * (19 + 5) * optInTimePeriod + 30) / 31 + 150) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#uniosc}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Band edge: the SuperSmoother's critical period. A
    *        larger value follows slower cycles (default 20; range 2..2000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int unioscDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( unioscLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode unioscImpl( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double a1;
      double s;
      double x0;
      double diff;
      double y;
      double absY;
      double y1;
      double c2;
      double y2;
      double c3;
      double diff1;
      double c1q;
      double peak;
      double x1;
      double x2;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 2000 ) {
         return RetCode.BAD_PARAM;
      }
      /* y1, y2, diff1 and peak are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = unioscLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
       * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
       * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
       * a last-bit libm difference in it moves the filter.
       */
      a1 = Math.exp(-1.414 * 3.14159 / (double)optInTimePeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInTimePeriod));
      c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
      c3 = -(a1 * a1);
      /* A quarter of c1: half for the average of two bars, half for Ehlers'
       * (x[0] - x[2])/2, so diff below is the plain difference. Both are exact.
       */
      c1q = 0.25 * (1.0 - c2 - c3);
      /* Zero state, the steady state of a flat price. */
      today = startIdx - lookbackTotal;
      x2 = inReal[today + 1];
      x1 = inReal[today + 2];
      diff1 = x1 - inReal[today];
      y1 = 0.0;
      y2 = 0.0;
      peak = 0.0;
      today += 3;
      /* Skip the rest of the lookback: run the recurrence, publish nothing. */
      i = lookbackTotal - 3;
      while( i != 0 ) {
         x0 = inReal[today];
         diff = x0 - x2;
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1q * (diff + diff1)));
         x2 = x1;
         x1 = x0;
         diff1 = diff;
         y2 = y1;
         y1 = y;
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
          * the bar rate at one fused step.
          */
         x0 = inReal[today];
         diff = x0 - x2;
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1q * (diff + diff1)));
         x2 = x1;
         x1 = x0;
         diff1 = diff;
         y2 = y1;
         y1 = y;
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         /* The smallest normal double: on a long flat run the peak decays to a
          * subnormal that never reaches 0, and the ratio would freeze there.
          */
         if( peak >= 2.2250738585072014e-308 ) {
            outReal[outIdx] = y / peak;
         } else {
            outReal[outIdx] = 0.0;
         }
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode unioscImpl( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double a1;
      double s;
      double x0;
      double diff;
      double y;
      double absY;
      double y1;
      double c2;
      double y2;
      double c3;
      double diff1;
      double c1q;
      double peak;
      double x1;
      double x2;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 2000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = unioscLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      a1 = Math.exp(-1.414 * 3.14159 / (double)optInTimePeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInTimePeriod));
      c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
      c3 = -(a1 * a1);
      c1q = 0.25 * (1.0 - c2 - c3);
      today = startIdx - lookbackTotal;
      x2 = (double)inReal[today + 1];
      x1 = (double)inReal[today + 2];
      diff1 = x1 - (double)inReal[today];
      y1 = 0.0;
      y2 = 0.0;
      peak = 0.0;
      today += 3;
      i = lookbackTotal - 3;
      while( i != 0 ) {
         x0 = (double)inReal[today];
         diff = x0 - x2;
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1q * (diff + diff1)));
         x2 = x1;
         x1 = x0;
         diff1 = diff;
         y2 = y1;
         y1 = y;
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         x0 = (double)inReal[today];
         diff = x0 - x2;
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1q * (diff + diff1)));
         x2 = x1;
         x1 = x0;
         diff1 = diff;
         y2 = y1;
         y1 = y;
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         if( peak >= 2.2250738585072014e-308 ) {
            outReal[outIdx] = y / peak;
         } else {
            outReal[outIdx] = 0.0;
         }
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * John Ehlers' Universal Oscillator: the two-bar price change, smoothed by
    * his SuperSmoother and divided by its own recent peak. One setting works
    * across symbols and price levels. Read it from -1 to 1, at the zero
    * crossings: a cross up through 0 marks a turn up, a cross down a turn down.
    * The output is exactly 1 or -1 on each bar that sets a new peak. After a
    * large move the reading stays small until the peak has decayed. The peak
    * halves about every 77 bars.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/uniosc">ta-lib.org/functions/uniosc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Some published ports take the cosine's angle in radians, or a one-bar price change, and give different values.</li>
    * <li>Ehlers' listing starts the peak at a small constant, which is a price level. Here it starts at 0, so the output does not depend on the price scale.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#unioscLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to measure; Ehlers uses the close.
    * @param optInTimePeriod Band edge: the SuperSmoother's critical period. A
    *        larger value follows slower cycles (default 20; range 2..2000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal The oscillator, from -1 to 1. Must hold at least
    *        {@code endIdx - max(startIdx, unioscLookback(...)) + 1} values, and never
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
    * @see Core#ssf
    * @see Core#fisher
    * @see Core#cg
    * @see Core#lrsi
    */
   public OutRange uniosc( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("UNIOSC", startIdx, endIdx);
      int guardStart = clampedStart("UNIOSC", startIdx, unioscLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("UNIOSC", "inReal", inReal, guardInLen);
      requireLength("UNIOSC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = unioscImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("UNIOSC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * John Ehlers' Universal Oscillator: the two-bar price change, smoothed by
    * his SuperSmoother and divided by its own recent peak. One setting works
    * across symbols and price levels. Read it from -1 to 1, at the zero
    * crossings: a cross up through 0 marks a turn up, a cross down a turn down.
    * The output is exactly 1 or -1 on each bar that sets a new peak. After a
    * large move the reading stays small until the peak has decayed. The peak
    * halves about every 77 bars.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/uniosc">ta-lib.org/functions/uniosc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Some published ports take the cosine's angle in radians, or a one-bar price change, and give different values.</li>
    * <li>Ehlers' listing starts the peak at a small constant, which is a price level. Here it starts at 0, so the output does not depend on the price scale.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#unioscLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to measure; Ehlers uses the close.
    * @param optInTimePeriod Band edge: the SuperSmoother's critical period. A
    *        larger value follows slower cycles (default 20; range 2..2000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal The oscillator, from -1 to 1. Must hold at least
    *        {@code endIdx - max(startIdx, unioscLookback(...)) + 1} values, and never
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
    * @see Core#ssf
    * @see Core#fisher
    * @see Core#cg
    * @see Core#lrsi
    */
   public OutRange uniosc( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("UNIOSC", startIdx, endIdx);
      int guardStart = clampedStart("UNIOSC", startIdx, unioscLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("UNIOSC", "inReal", inReal, guardInLen);
      requireLength("UNIOSC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = unioscImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("UNIOSC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live UNIOSC stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#uniosc} over the same series.
    * Open with {@link Core#unioscOpen}; there is no close — the handle is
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
   public static final class UnioscStream {
      private Core core;
      private int optInTimePeriod;
      private double y1;
      private double c2;
      private double y2;
      private double c3;
      private double diff1;
      private double c1q;
      private double peak;
      private double x1;
      private double x2;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private UnioscStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#uniosc} reports over the same bars: the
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
            throw failure("UNIOSC advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private UnioscStream( UnioscStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.y1 = other.y1;
         this.c2 = other.c2;
         this.y2 = other.y2;
         this.c3 = other.c3;
         this.diff1 = other.diff1;
         this.c1q = other.c1q;
         this.peak = other.peak;
         this.x1 = other.x1;
         this.x2 = other.x2;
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
            throw failure("UNIOSC update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("UNIOSC update", "inReal");
         core.unioscStepImpl(this, inReal);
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
            throw nonFiniteBar("UNIOSC peek", "inReal");
         UnioscStream sp = this;
         double x0;
         double diff;
         double y;
         double absY;
         double cur_outReal;
         double diff1 = sp.diff1;
         double peak = sp.peak;
         double x2 = sp.x2;
         double y1 = sp.y1;
         double y2 = sp.y2;
         /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
          * the bar rate at one fused step.
          */
         x0 = inReal;
         diff = x0 - x2;
         y = Math.fma(sp.c2, y1, Math.fma(sp.c3, y2, sp.c1q * (diff + diff1)));
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         /* The smallest normal double: on a long flat run the peak decays to a
          * subnormal that never reaches 0, and the ratio would freeze there.
          */
         if( peak >= 2.2250738585072014e-308 ) {
            cur_outReal = y / peak;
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
      public UnioscStream clone() {
         return new UnioscStream(this);
      }
   }
   private void unioscStepImpl( UnioscStream sp, double inReal )
   {
      double x0;
      double diff;
      double y;
      double absY;
      /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
       * the bar rate at one fused step.
       */
      x0 = inReal;
      diff = x0 - sp.x2;
      y = Math.fma(sp.c2, sp.y1, Math.fma(sp.c3, sp.y2, sp.c1q * (diff + sp.diff1)));
      sp.x2 = sp.x1;
      sp.x1 = x0;
      sp.diff1 = diff;
      sp.y2 = sp.y1;
      sp.y1 = y;
      sp.peak = 0.991 * sp.peak;
      absY = Math.abs(y);
      if( absY > sp.peak ) {
         sp.peak = absY;
      }
      /* The smallest normal double: on a long flat run the peak decays to a
       * subnormal that never reaches 0, and the ratio would freeze there.
       */
      if( sp.peak >= 2.2250738585072014e-308 ) {
         sp.cur_outReal = y / sp.peak;
      } else {
         sp.cur_outReal = 0.0;
      }
   }
   private RetCode unioscOpenImpl( UnioscStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double a1;
      double s;
      double x0 = 0;
      double diff = 0;
      double y = 0;
      double absY = 0;
      double y1;
      double c2;
      double y2;
      double c3;
      double diff1;
      double c1q;
      double peak;
      double x1;
      double x2;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 2000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* y1, y2, diff1 and peak are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = unioscLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
       * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
       * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
       * a last-bit libm difference in it moves the filter.
       */
      a1 = Math.exp(-1.414 * 3.14159 / (double)optInTimePeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInTimePeriod));
      c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
      c3 = -(a1 * a1);
      /* A quarter of c1: half for the average of two bars, half for Ehlers'
       * (x[0] - x[2])/2, so diff below is the plain difference. Both are exact.
       */
      c1q = 0.25 * (1.0 - c2 - c3);
      /* Zero state, the steady state of a flat price. */
      today = startIdx - lookbackTotal;
      x2 = inReal[today + 1];
      x1 = inReal[today + 2];
      diff1 = x1 - inReal[today];
      y1 = 0.0;
      y2 = 0.0;
      peak = 0.0;
      today += 3;
      /* Skip the rest of the lookback: run the recurrence, publish nothing. */
      i = lookbackTotal - 3;
      while( i != 0 ) {
         x0 = inReal[today];
         diff = x0 - x2;
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1q * (diff + diff1)));
         x2 = x1;
         x1 = x0;
         diff1 = diff;
         y2 = y1;
         y1 = y;
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
          * the bar rate at one fused step.
          */
         x0 = inReal[today];
         diff = x0 - x2;
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1q * (diff + diff1)));
         x2 = x1;
         x1 = x0;
         diff1 = diff;
         y2 = y1;
         y1 = y;
         peak = 0.991 * peak;
         absY = Math.abs(y);
         if( absY > peak ) {
            peak = absY;
         }
         /* The smallest normal double: on a long flat run the peak decays to a
          * subnormal that never reaches 0, and the ratio would freeze there.
          */
         if( peak >= 2.2250738585072014e-308 ) {
            outReal[outIdx * outStride] = y / peak;
         } else {
            outReal[outIdx * outStride] = 0.0;
         }
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      sp.optInTimePeriod = optInTimePeriod;
      sp.y1 = y1;
      sp.c2 = c2;
      sp.y2 = y2;
      sp.c3 = c3;
      sp.diff1 = diff1;
      sp.c1q = c1q;
      sp.peak = peak;
      sp.x1 = x1;
      sp.x2 = x2;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* unioscOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   UnioscStream unioscOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      UnioscStream sp = new UnioscStream(this);
      RetCode retCode = unioscOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("UNIOSC openAndFill", inReal.length, startIdx, unioscLookback(optInTimePeriod));
      }
      throw streamFailure("UNIOSC openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind unioscOpen (composition seam). */
   UnioscStream unioscOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      UnioscStream sp = new UnioscStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = unioscOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("UNIOSC open", inReal.length, startIdx, unioscLookback(optInTimePeriod));
      }
      throw streamFailure("UNIOSC open", retCode);
   }
   /**
    * Open a live UNIOSC stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#uniosc} at that bar.
    * <p>The history must hold at least {@code unioscLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public UnioscStream unioscOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("UNIOSC open", "inReal", inReal);
      requireHistory("UNIOSC open", inReal.length);
      return unioscOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#unioscOpen} that also fills the output array(s) bit-identically
    * to {@link Core#uniosc} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link UnioscStream#outRange()}.
    */
   public UnioscStream unioscOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("UNIOSC openAndFill", "inReal", inReal);
      requireHistory("UNIOSC openAndFill", inReal.length);
      int guardOutLen = openFillCount("UNIOSC openAndFill", inReal.length, unioscLookback(optInTimePeriod));
      requireLength("UNIOSC openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("UNIOSC openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return unioscOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
