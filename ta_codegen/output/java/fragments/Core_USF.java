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
 *  122226 MF,CC  First version (issue #752).
 */

   /**
    * Number of leading input bars {@link Core#usf} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    * <p>This function is recursive, so the result also includes this
    * {@code Core}'s unstable-period setting — which is why it is an instance
    * method.
    *
    * @param optInTimePeriod Critical period. A larger value smooths more; from
    *        20 up, only cycles shorter than about 0.7 of it are reduced (default 20;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int usfLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return -1;
      }
      int structural;
      if( optInTimePeriod == 1 ) {
         return this.unstableCount(FuncUnstId.USF.ordinal(), 0, 0) ;
      }
      /* Ehlers' three-bar seed is state, never an output. */
      structural = optInTimePeriod - 1;
      if( structural < 3 ) {
         structural = 3;
      }
      return structural + this.unstableCount(FuncUnstId.USF.ordinal(), ((optInTimePeriod > 1) ? (7 * (10 + 2) * optInTimePeriod + 30) / 31 : 0), ((optInTimePeriod > 1) ? (7 * (19 + 2) * optInTimePeriod + 30) / 31 : 0)) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#usf}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Critical period. A larger value smooths more; from
    *        20 up, only cycles shorter than about 0.7 of it are reduced (default 20;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int usfDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( usfLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode usfImpl( int startIdx,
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
      double hp;
      double hp1;
      double c2;
      double hp2;
      double c3;
      double c1;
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
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      /* hp1 and hp2 are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = usfLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      /* No smoothing at period 1, as MA gives for every MAType. The formula itself
       * is not the identity there.
       */
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         today = startIdx;
         while( today <= endIdx ) {
            outReal[outIdx++] = inReal[today++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      /* The poles of SSF, with Ehlers' constants as he prints them: 1.414 and
       * 3.14159 in the radius, a full-precision pi in the angle. Keep the cosine
       * as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where a
       * last-bit libm difference in it moves the filter.
       */
      a1 = Math.exp(-1.414 * 3.14159 / (double)optInTimePeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInTimePeriod));
      c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
      c3 = -(a1 * a1);
      c1 = (1.0 + c2 - c3) / 4.0;
      /* The output is the price over the first three bars of the history, so the
       * high-pass starts at 0.
       */
      today = startIdx - lookbackTotal;
      x2 = inReal[today + 1];
      x1 = inReal[today + 2];
      hp1 = 0.0;
      hp2 = 0.0;
      today += 3;
      /* Skip the rest of the lookback: run the recurrence, publish nothing. */
      i = lookbackTotal - 3;
      while( i != 0 ) {
         x0 = inReal[today];
         hp = Math.fma(c2, hp1, Math.fma(c3, hp2, c1 * (x0 - 2.0 * x1 + x2)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* The input minus its high-pass, not the closed form on the output: a
          * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
          * the newest value, so that keeps the bar rate at one fused step.
          */
         x0 = inReal[today];
         hp = Math.fma(c2, hp1, Math.fma(c3, hp2, c1 * (x0 - 2.0 * x1 + x2)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         outReal[outIdx] = x0 - hp;
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode usfImpl( int startIdx,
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
      double hp;
      double hp1;
      double c2;
      double hp2;
      double c3;
      double c1;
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
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = usfLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         today = startIdx;
         while( today <= endIdx ) {
            outReal[outIdx++] = (double)inReal[today++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      a1 = Math.exp(-1.414 * 3.14159 / (double)optInTimePeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInTimePeriod));
      c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
      c3 = -(a1 * a1);
      c1 = (1.0 + c2 - c3) / 4.0;
      today = startIdx - lookbackTotal;
      x2 = (double)inReal[today + 1];
      x1 = (double)inReal[today + 2];
      hp1 = 0.0;
      hp2 = 0.0;
      today += 3;
      i = lookbackTotal - 3;
      while( i != 0 ) {
         x0 = (double)inReal[today];
         hp = Math.fma(c2, hp1, Math.fma(c3, hp2, c1 * (x0 - 2.0 * x1 + x2)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         x0 = (double)inReal[today];
         hp = Math.fma(c2, hp1, Math.fma(c3, hp2, c1 * (x0 - 2.0 * x1 + x2)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         outReal[outIdx] = x0 - hp;
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * John Ehlers' Ultimate Smoother: the price minus its fast part, which a
    * two-pole high-pass filter extracts. Read it as a smoothed price line that
    * lags less than {@code SSF} at the same period and is less smooth. A flat
    * market returns the price itself. Cycles much longer than the critical
    * period pass with almost no delay, those near it come out up to 27% larger,
    * and a two-bar alternation is removed entirely. The line overshoots: after
    * a jump it passes the new price by about a fifth of the move, so it can
    * leave the range of its input.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/usf">ta-lib.org/functions/usf</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input, consistent with {@code MA(period=1)} for every MAType.</li>
    * <li>Many ports use a full-precision {@code pi} throughout, or start one bar later, and differ slightly from this function, the start only on the first bars.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#usfLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to smooth; Ehlers uses the close.
    * @param optInTimePeriod Critical period. A larger value smooths more; from
    *        20 up, only cycles shorter than about 0.7 of it are reduced (default 20;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal The smoothed line, on the same scale as the input. Must
    *        hold at least {@code endIdx - max(startIdx, usfLookback(...)) + 1} values,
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
    * @see Core#ssf
    * @see Core#roofing
    * @see Core#swak2php
    * @see Core#ma
    */
   public OutRange usf( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("USF", startIdx, endIdx);
      int guardStart = clampedStart("USF", startIdx, usfLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("USF", "inReal", inReal, guardInLen);
      requireLength("USF", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = usfImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("USF", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * John Ehlers' Ultimate Smoother: the price minus its fast part, which a
    * two-pole high-pass filter extracts. Read it as a smoothed price line that
    * lags less than {@code SSF} at the same period and is less smooth. A flat
    * market returns the price itself. Cycles much longer than the critical
    * period pass with almost no delay, those near it come out up to 27% larger,
    * and a two-bar alternation is removed entirely. The line overshoots: after
    * a jump it passes the new price by about a fifth of the move, so it can
    * leave the range of its input.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/usf">ta-lib.org/functions/usf</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input, consistent with {@code MA(period=1)} for every MAType.</li>
    * <li>Many ports use a full-precision {@code pi} throughout, or start one bar later, and differ slightly from this function, the start only on the first bars.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#usfLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to smooth; Ehlers uses the close.
    * @param optInTimePeriod Critical period. A larger value smooths more; from
    *        20 up, only cycles shorter than about 0.7 of it are reduced (default 20;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal The smoothed line, on the same scale as the input. Must
    *        hold at least {@code endIdx - max(startIdx, usfLookback(...)) + 1} values,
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
    * @see Core#ssf
    * @see Core#roofing
    * @see Core#swak2php
    * @see Core#ma
    */
   public OutRange usf( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("USF", startIdx, endIdx);
      int guardStart = clampedStart("USF", startIdx, usfLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("USF", "inReal", inReal, guardInLen);
      requireLength("USF", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = usfImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("USF", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live USF stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#usf} over the same series.
    * Open with {@link Core#usfOpen}; there is no close — the handle is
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
   public static final class UsfStream {
      private double hp1;
      private double c1;
      private double c3;
      private double x2;
      private double cur_outReal;
      private double x1;
      private double c2;
      private double hp2;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private int outRangeBegIdx;

      private UsfStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#usf} reports over the same bars: the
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
      public OutRange outRange() { return new OutRange(outRangeBegIdx, INDEX_MAX + 1 - outRangeBegIdx - (left & 0x7FFFFFFF)); }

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
         if( (this.left & 0x7FFFFFFF) == 0 )
            throw failure("USF advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private UsfStream( UsfStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.hp1 = other.hp1;
         this.c2 = other.c2;
         this.hp2 = other.hp2;
         this.c3 = other.c3;
         this.c1 = other.c1;
         this.x1 = other.x1;
         this.x2 = other.x2;
         this.cur_outReal = other.cur_outReal;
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
         int left = this.left;
         if( left <= 0 ) {
            if( (left & 0x7FFFFFFF) == 0 )
               throw failure("USF update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("USF update", "inReal");
            Core.usfRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("USF update", "inReal");
         Core.usfStepImpl(this, inReal);
         this.left = left - 1;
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
            throw nonFiniteBar("USF peek", "inReal");
         UsfStream sp = this;
         double x0;
         double hp;
         double cur_outReal;
         double hp1 = sp.hp1;
         double hp2 = sp.hp2;
         double x1 = sp.x1;
         double x2 = sp.x2;
         if( sp.left < 0 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         /* The input minus its high-pass, not the closed form on the output: a
          * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
          * the newest value, so that keeps the bar rate at one fused step.
          */
         x0 = inReal;
         hp = Math.fma(sp.c2, hp1, Math.fma(sp.c3, hp2, sp.c1 * (x0 - 2.0 * x1 + x2)));
         cur_outReal = x0 - hp;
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
      public UsfStream clone() {
         return new UsfStream(this);
      }
   }
   private static void usfStepImpl( UsfStream sp, double inReal )
   {
      double x0;
      double hp;
      /* The input minus its high-pass, not the closed form on the output: a
       * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
       * the newest value, so that keeps the bar rate at one fused step.
       */
      x0 = inReal;
      hp = Math.fma(sp.c2, sp.hp1, Math.fma(sp.c3, sp.hp2, sp.c1 * (x0 - 2.0 * sp.x1 + sp.x2)));
      sp.x2 = sp.x1;
      sp.x1 = x0;
      sp.hp2 = sp.hp1;
      sp.hp1 = hp;
      sp.cur_outReal = x0 - hp;
   }
   private static void usfRareStepImpl( UsfStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode usfOpenImpl( UsfStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double a1;
      double s;
      double x0 = 0;
      double hp = 0;
      double hp1;
      double c2;
      double hp2;
      double c3;
      double c1;
      double x1;
      double x2;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 ) {
         int fillLb = usfLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.hp1 = 0.0;
         sp.c2 = 0.0;
         sp.hp2 = 0.0;
         sp.c3 = 0.0;
         sp.c1 = 0.0;
         sp.x1 = 0.0;
         sp.x2 = 0.0;
         outBegIdx.value = fillLb;
         outNBElement.value = historyLen - fillLb;
         if( outStride == 0 ) {
            outReal[0] = inReal[historyLen - 1];
         } else {
            for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {
               outReal[fillIdx] = inReal[fillLb + fillIdx];
            }
         }
         sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
         return RetCode.SUCCESS;
      }
      /* hp1 and hp2 are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = usfLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* The poles of SSF, with Ehlers' constants as he prints them: 1.414 and
       * 3.14159 in the radius, a full-precision pi in the angle. Keep the cosine
       * as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where a
       * last-bit libm difference in it moves the filter.
       */
      a1 = Math.exp(-1.414 * 3.14159 / (double)optInTimePeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInTimePeriod));
      c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
      c3 = -(a1 * a1);
      c1 = (1.0 + c2 - c3) / 4.0;
      /* The output is the price over the first three bars of the history, so the
       * high-pass starts at 0.
       */
      today = startIdx - lookbackTotal;
      x2 = inReal[today + 1];
      x1 = inReal[today + 2];
      hp1 = 0.0;
      hp2 = 0.0;
      today += 3;
      /* Skip the rest of the lookback: run the recurrence, publish nothing. */
      i = lookbackTotal - 3;
      while( i != 0 ) {
         x0 = inReal[today];
         hp = Math.fma(c2, hp1, Math.fma(c3, hp2, c1 * (x0 - 2.0 * x1 + x2)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* The input minus its high-pass, not the closed form on the output: a
          * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
          * the newest value, so that keeps the bar rate at one fused step.
          */
         x0 = inReal[today];
         hp = Math.fma(c2, hp1, Math.fma(c3, hp2, c1 * (x0 - 2.0 * x1 + x2)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         outReal[outIdx * outStride] = x0 - hp;
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      sp.hp1 = hp1;
      sp.c2 = c2;
      sp.hp2 = hp2;
      sp.c3 = c3;
      sp.c1 = c1;
      sp.x1 = x1;
      sp.x2 = x2;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* usfOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   UsfStream usfOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      UsfStream sp = new UsfStream();
      RetCode retCode = usfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("USF openAndFill", inReal.length, startIdx, usfLookback(optInTimePeriod));
      }
      throw streamFailure("USF openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind usfOpen (composition seam). */
   UsfStream usfOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      UsfStream sp = new UsfStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = usfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("USF open", inReal.length, startIdx, usfLookback(optInTimePeriod));
      }
      throw streamFailure("USF open", retCode);
   }
   /**
    * Open a live USF stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#usf} at that bar.
    * <p>The history must hold at least {@code usfLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public UsfStream usfOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("USF open", "inReal", inReal);
      requireHistory("USF open", inReal.length);
      return usfOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#usfOpen} that also fills the output array(s) bit-identically
    * to {@link Core#usf} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link UsfStream#outRange()}.
    */
   public UsfStream usfOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("USF openAndFill", "inReal", inReal);
      requireHistory("USF openAndFill", inReal.length);
      int guardOutLen = openFillCount("USF openAndFill", inReal.length, usfLookback(optInTimePeriod));
      requireLength("USF openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("USF openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return usfOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double usfStepTape( UsfStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      if( sp.left < 0 )
         usfRareStepImpl(sp, inReal);
      else
         usfStepImpl(sp, inReal);
      sp.left--;
      return sp.cur_outReal;
   }
   private double usfPeekTape( UsfStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      return sp.peek(inReal);
   }
   private int usfTapeDetach( UsfStream sp )
   {
      return 0;
   }
