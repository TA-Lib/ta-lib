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
 *  122226 MF,CC  First version (issue #750).
 */

   /**
    * Number of leading input bars {@link Core#roofing} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    * <p>This function is recursive, so the result also includes this
    * {@code Core}'s unstable-period setting — which is why it is an instance
    * method.
    *
    * @param optInLPPeriod SuperSmoother critical period; shorter cycles are
    *        removed (default 10; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInHPPeriod High-pass critical period; longer cycles are removed
    *        (default 48; range 3..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int roofingLookback( int optInLPPeriod, int optInHPPeriod )
   {
      if( optInLPPeriod == Integer.MIN_VALUE ) {
         optInLPPeriod = 10;
      } else if( optInLPPeriod < 2 || optInLPPeriod > 10000 ) {
         return -1;
      }
      if( optInHPPeriod == Integer.MIN_VALUE ) {
         optInHPPeriod = 48;
      } else if( optInHPPeriod < 3 || optInHPPeriod > 10000 ) {
         return -1;
      }
      int structural;
      /* SSF's lookback for the last stage. The seed bar's 0 is never an output.
       *
       * Auto: the high-pass has a double pole at 1 - alpha1 and the SuperSmoother a
       * complex pair at radius exp(-1.414*3.14159/LP); either one's e-fold costs at
       * most its own period over 4.4422 bars, taken as 5/22 of it. The slower stage
       * sets the per-level part. The four slots start apart, so the difference of
       * two starts is any mix of the four modes: against the largest it ever shows,
       * the worst mix costs 5 more e-folds of the longer period and 2 of the
       * shorter, sized at K = 37 (rules_check.py).
       */
      structural = optInLPPeriod - 1;
      if( structural < 3 ) {
         structural = 3;
      }
      if( optInLPPeriod > optInHPPeriod ) {
         return structural + this.unstableCount(FuncUnstId.ROOFING.ordinal(), (5 * ((10 + 5) * optInLPPeriod + 2 * optInHPPeriod) + 21) / 22, (5 * ((19 + 5) * optInLPPeriod + 2 * optInHPPeriod) + 21) / 22) ;
      }
      return structural + this.unstableCount(FuncUnstId.ROOFING.ordinal(), (5 * ((10 + 5) * optInHPPeriod + 2 * optInLPPeriod) + 21) / 22, (5 * ((19 + 5) * optInHPPeriod + 2 * optInLPPeriod) + 21) / 22) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#roofing}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInLPPeriod SuperSmoother critical period; shorter cycles are
    *        removed (default 10; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInHPPeriod High-pass critical period; longer cycles are removed
    *        (default 48; range 3..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int roofingDisplayShift( int optInLPPeriod, int optInHPPeriod, int outputIdx )
   {
      if( roofingLookback( optInLPPeriod, optInHPPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode roofingImpl( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInLPPeriod,
                        int optInHPPeriod,
                        MInteger outBegIdx,
                        MInteger outNBElement,
                        double outReal[] )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double h;
      double sh;
      double ch;
      double alpha1;
      double om;
      double radius;
      double s;
      double c0;
      double x0;
      double x1;
      double x2;
      double hp;
      double y;
      double hp1;
      double a1;
      double y1;
      double c2;
      double hp2;
      double a2;
      double y2;
      double c3;
      double c1h;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInLPPeriod == Integer.MIN_VALUE ) {
         optInLPPeriod = 10;
      } else if( optInLPPeriod < 2 || optInLPPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInHPPeriod == Integer.MIN_VALUE ) {
         optInHPPeriod = 48;
      } else if( optInHPPeriod < 3 || optInHPPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      /* hp1, hp2, y1 and y2 are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = roofingLookback(optInLPPeriod, optInHPPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      /* Ehlers' high-pass alpha, (cos t + sin t - 1) / cos t at t = .707*360/HP
       * degrees, so a full-precision pi in the angle.
       *
       * Keep it in the half angle h = t/2: cos t + sin t - 1 cancels more digits
       * the longer the period, and the cutoff drifts with them.
       */
      h = 0.707 * 3.141592653589793 / (double)optInHPPeriod;
      sh = Math.sin(h);
      ch = Math.cos(h);
      alpha1 = 2.0 * sh * (ch - sh) / (1.0 - 2.0 * sh * sh);
      om = 1.0 - alpha1;
      c0 = (1.0 - alpha1 / 2.0) * (1.0 - alpha1 / 2.0);
      a1 = 2.0 * om;
      a2 = -(om * om);
      /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
       * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
       * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
       * a last-bit libm difference in it moves the filter.
       */
      radius = Math.exp(-1.414 * 3.14159 / (double)optInLPPeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInLPPeriod));
      c2 = 2.0 * radius * (1.0 - 2.0 * s * s);
      c3 = -(radius * radius);
      c1h = 0.5 * (1.0 - c2 - c3);
      /* Start in the steady state of a constant input equal to the first bar: the
       * high-pass answers 0 for a constant, so both stages start at 0.
       */
      today = startIdx - lookbackTotal;
      x1 = inReal[today];
      x2 = x1;
      hp1 = 0.0;
      hp2 = 0.0;
      y1 = 0.0;
      y2 = 0.0;
      /* Skip the lookback: run the recurrence, publish nothing. */
      i = lookbackTotal;
      while( i != 0 ) {
         x0 = inReal[today];
         hp = Math.fma(a1, hp1, Math.fma(a2, hp2, c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1h * (hp + hp1)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         y2 = y1;
         y1 = y;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
          * its stage, so that keeps the bar rate at one fused step.
          */
         x0 = inReal[today];
         hp = Math.fma(a1, hp1, Math.fma(a2, hp2, c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1h * (hp + hp1)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         y2 = y1;
         y1 = y;
         outReal[outIdx] = y;
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode roofingImpl( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInLPPeriod,
                        int optInHPPeriod,
                        MInteger outBegIdx,
                        MInteger outNBElement,
                        double outReal[] )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double h;
      double sh;
      double ch;
      double alpha1;
      double om;
      double radius;
      double s;
      double c0;
      double x0;
      double x1;
      double x2;
      double hp;
      double y;
      double hp1;
      double a1;
      double y1;
      double c2;
      double hp2;
      double a2;
      double y2;
      double c3;
      double c1h;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInLPPeriod == Integer.MIN_VALUE ) {
         optInLPPeriod = 10;
      } else if( optInLPPeriod < 2 || optInLPPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInHPPeriod == Integer.MIN_VALUE ) {
         optInHPPeriod = 48;
      } else if( optInHPPeriod < 3 || optInHPPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = roofingLookback(optInLPPeriod, optInHPPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      h = 0.707 * 3.141592653589793 / (double)optInHPPeriod;
      sh = Math.sin(h);
      ch = Math.cos(h);
      alpha1 = 2.0 * sh * (ch - sh) / (1.0 - 2.0 * sh * sh);
      om = 1.0 - alpha1;
      c0 = (1.0 - alpha1 / 2.0) * (1.0 - alpha1 / 2.0);
      a1 = 2.0 * om;
      a2 = -(om * om);
      radius = Math.exp(-1.414 * 3.14159 / (double)optInLPPeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInLPPeriod));
      c2 = 2.0 * radius * (1.0 - 2.0 * s * s);
      c3 = -(radius * radius);
      c1h = 0.5 * (1.0 - c2 - c3);
      today = startIdx - lookbackTotal;
      x1 = (double)inReal[today];
      x2 = x1;
      hp1 = 0.0;
      hp2 = 0.0;
      y1 = 0.0;
      y2 = 0.0;
      i = lookbackTotal;
      while( i != 0 ) {
         x0 = (double)inReal[today];
         hp = Math.fma(a1, hp1, Math.fma(a2, hp2, c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1h * (hp + hp1)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         y2 = y1;
         y1 = y;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         x0 = (double)inReal[today];
         hp = Math.fma(a1, hp1, Math.fma(a2, hp2, c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1h * (hp + hp1)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         y2 = y1;
         y1 = y;
         outReal[outIdx] = y;
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * John Ehlers' Roofing Filter: a two-pole high-pass followed by a
    * SuperSmoother, which keeps the cycles between two periods. The trend and
    * the bar-to-bar noise are both removed. Read it as an oscillator around
    * zero, not as price. A flat market answers 0 and a steady trend settles at
    * 0, so what is left is the swing. Ehlers uses it as the first stage of his
    * later oscillators. Keep the high-pass period above the low-pass one: at
    * equal periods at most half of a cycle's amplitude comes through, and less
    * as the high-pass period falls further.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/roofing">ta-lib.org/functions/roofing</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>This is the filter of 2013. Ehlers' later listings replace the high-pass with a two-pole Butterworth one of the same period, a different curve.</li>
    * <li>The one-pole roofing filter is {@code TA_SSF} over {@code TA_SWAK_HP}, apart from the first bars.</li>
    * <li>Implementations with an exact {@code sqrt(2)} and {@code pi} in place of Ehlers' constants differ from this function in about the fourth significant digit.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#roofingLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to filter; Ehlers uses the close.
    * @param optInLPPeriod SuperSmoother critical period; shorter cycles are
    *        removed (default 10; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInHPPeriod High-pass critical period; longer cycles are removed
    *        (default 48; range 3..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal The band between the two periods, centred on zero. Must
    *        hold at least {@code endIdx - max(startIdx, roofingLookback(...)) + 1}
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
    * @see Core#ssf
    * @see Core#swak2php
    * @see Core#swakHp
    * @see Core#swakBp
    */
   public OutRange roofing( int startIdx,
                            int endIdx,
                            double inReal[],
                            int optInLPPeriod,
                            int optInHPPeriod,
                            double outReal[] )
   {
      requireIndexRange("ROOFING", startIdx, endIdx);
      int guardStart = clampedStart("ROOFING", startIdx, roofingLookback(optInLPPeriod, optInHPPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ROOFING", "inReal", inReal, guardInLen);
      requireLength("ROOFING", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = roofingImpl(startIdx, endIdx, inReal, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ROOFING", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * John Ehlers' Roofing Filter: a two-pole high-pass followed by a
    * SuperSmoother, which keeps the cycles between two periods. The trend and
    * the bar-to-bar noise are both removed. Read it as an oscillator around
    * zero, not as price. A flat market answers 0 and a steady trend settles at
    * 0, so what is left is the swing. Ehlers uses it as the first stage of his
    * later oscillators. Keep the high-pass period above the low-pass one: at
    * equal periods at most half of a cycle's amplitude comes through, and less
    * as the high-pass period falls further.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/roofing">ta-lib.org/functions/roofing</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>This is the filter of 2013. Ehlers' later listings replace the high-pass with a two-pole Butterworth one of the same period, a different curve.</li>
    * <li>The one-pole roofing filter is {@code TA_SSF} over {@code TA_SWAK_HP}, apart from the first bars.</li>
    * <li>Implementations with an exact {@code sqrt(2)} and {@code pi} in place of Ehlers' constants differ from this function in about the fourth significant digit.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#roofingLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to filter; Ehlers uses the close.
    * @param optInLPPeriod SuperSmoother critical period; shorter cycles are
    *        removed (default 10; range 2..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInHPPeriod High-pass critical period; longer cycles are removed
    *        (default 48; range 3..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal The band between the two periods, centred on zero. Must
    *        hold at least {@code endIdx - max(startIdx, roofingLookback(...)) + 1}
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
    * @see Core#ssf
    * @see Core#swak2php
    * @see Core#swakHp
    * @see Core#swakBp
    */
   public OutRange roofing( int startIdx,
                            int endIdx,
                            float inReal[],
                            int optInLPPeriod,
                            int optInHPPeriod,
                            double outReal[] )
   {
      requireIndexRange("ROOFING", startIdx, endIdx);
      int guardStart = clampedStart("ROOFING", startIdx, roofingLookback(optInLPPeriod, optInHPPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ROOFING", "inReal", inReal, guardInLen);
      requireLength("ROOFING", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = roofingImpl(startIdx, endIdx, inReal, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ROOFING", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ROOFING stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#roofing} over the same series.
    * Open with {@link Core#roofingOpen}; there is no close — the handle is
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
   public static final class RoofingStream {
      private Core core;
      private int optInLPPeriod;
      private int optInHPPeriod;
      private double c0;
      private double x1;
      private double x2;
      private double hp1;
      private double a1;
      private double y1;
      private double c2;
      private double hp2;
      private double a2;
      private double y2;
      private double c3;
      private double c1h;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private RoofingStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#roofing} reports over the same bars: the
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
            throw failure("ROOFING advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private RoofingStream( RoofingStream other ) {
         this.core = other.core;
         this.optInLPPeriod = other.optInLPPeriod;
         this.optInHPPeriod = other.optInHPPeriod;
         this.c0 = other.c0;
         this.x1 = other.x1;
         this.x2 = other.x2;
         this.hp1 = other.hp1;
         this.a1 = other.a1;
         this.y1 = other.y1;
         this.c2 = other.c2;
         this.hp2 = other.hp2;
         this.a2 = other.a2;
         this.y2 = other.y2;
         this.c3 = other.c3;
         this.c1h = other.c1h;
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
            throw failure("ROOFING update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("ROOFING update", "inReal");
         core.roofingStepImpl(this, inReal);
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
            throw nonFiniteBar("ROOFING peek", "inReal");
         RoofingStream sp = this;
         double x0;
         double hp;
         double y;
         double cur_outReal;
         double hp1 = sp.hp1;
         double hp2 = sp.hp2;
         double x1 = sp.x1;
         double x2 = sp.x2;
         double y1 = sp.y1;
         double y2 = sp.y2;
         /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
          * its stage, so that keeps the bar rate at one fused step.
          */
         x0 = inReal;
         hp = Math.fma(sp.a1, hp1, Math.fma(sp.a2, hp2, sp.c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(sp.c2, y1, Math.fma(sp.c3, y2, sp.c1h * (hp + hp1)));
         cur_outReal = y;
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
      public RoofingStream clone() {
         return new RoofingStream(this);
      }
   }
   private void roofingStepImpl( RoofingStream sp, double inReal )
   {
      double x0;
      double hp;
      double y;
      /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
       * its stage, so that keeps the bar rate at one fused step.
       */
      x0 = inReal;
      hp = Math.fma(sp.a1, sp.hp1, Math.fma(sp.a2, sp.hp2, sp.c0 * (x0 - 2.0 * sp.x1 + sp.x2)));
      y = Math.fma(sp.c2, sp.y1, Math.fma(sp.c3, sp.y2, sp.c1h * (hp + sp.hp1)));
      sp.x2 = sp.x1;
      sp.x1 = x0;
      sp.hp2 = sp.hp1;
      sp.hp1 = hp;
      sp.y2 = sp.y1;
      sp.y1 = y;
      sp.cur_outReal = y;
   }
   private RetCode roofingOpenImpl( RoofingStream sp, double inReal[], int startIdx, int optInLPPeriod, int optInHPPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double h;
      double sh;
      double ch;
      double alpha1;
      double om;
      double radius;
      double s;
      double c0;
      double x0 = 0;
      double x1;
      double x2;
      double hp = 0;
      double y = 0;
      double hp1;
      double a1;
      double y1;
      double c2;
      double hp2;
      double a2;
      double y2;
      double c3;
      double c1h;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInLPPeriod == Integer.MIN_VALUE ) {
         optInLPPeriod = 10;
      } else if( optInLPPeriod < 2 || optInLPPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInHPPeriod == Integer.MIN_VALUE ) {
         optInHPPeriod = 48;
      } else if( optInHPPeriod < 3 || optInHPPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* hp1, hp2, y1 and y2 are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = roofingLookback(optInLPPeriod, optInHPPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Ehlers' high-pass alpha, (cos t + sin t - 1) / cos t at t = .707*360/HP
       * degrees, so a full-precision pi in the angle.
       *
       * Keep it in the half angle h = t/2: cos t + sin t - 1 cancels more digits
       * the longer the period, and the cutoff drifts with them.
       */
      h = 0.707 * 3.141592653589793 / (double)optInHPPeriod;
      sh = Math.sin(h);
      ch = Math.cos(h);
      alpha1 = 2.0 * sh * (ch - sh) / (1.0 - 2.0 * sh * sh);
      om = 1.0 - alpha1;
      c0 = (1.0 - alpha1 / 2.0) * (1.0 - alpha1 / 2.0);
      a1 = 2.0 * om;
      a2 = -(om * om);
      /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
       * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
       * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
       * a last-bit libm difference in it moves the filter.
       */
      radius = Math.exp(-1.414 * 3.14159 / (double)optInLPPeriod);
      s = Math.sin(1.414 * 3.141592653589793 / (2.0 * (double)optInLPPeriod));
      c2 = 2.0 * radius * (1.0 - 2.0 * s * s);
      c3 = -(radius * radius);
      c1h = 0.5 * (1.0 - c2 - c3);
      /* Start in the steady state of a constant input equal to the first bar: the
       * high-pass answers 0 for a constant, so both stages start at 0.
       */
      today = startIdx - lookbackTotal;
      x1 = inReal[today];
      x2 = x1;
      hp1 = 0.0;
      hp2 = 0.0;
      y1 = 0.0;
      y2 = 0.0;
      /* Skip the lookback: run the recurrence, publish nothing. */
      i = lookbackTotal;
      while( i != 0 ) {
         x0 = inReal[today];
         hp = Math.fma(a1, hp1, Math.fma(a2, hp2, c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1h * (hp + hp1)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         y2 = y1;
         y1 = y;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
          * its stage, so that keeps the bar rate at one fused step.
          */
         x0 = inReal[today];
         hp = Math.fma(a1, hp1, Math.fma(a2, hp2, c0 * (x0 - 2.0 * x1 + x2)));
         y = Math.fma(c2, y1, Math.fma(c3, y2, c1h * (hp + hp1)));
         x2 = x1;
         x1 = x0;
         hp2 = hp1;
         hp1 = hp;
         y2 = y1;
         y1 = y;
         outReal[outIdx * outStride] = y;
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      sp.optInLPPeriod = optInLPPeriod;
      sp.optInHPPeriod = optInHPPeriod;
      sp.c0 = c0;
      sp.x1 = x1;
      sp.x2 = x2;
      sp.hp1 = hp1;
      sp.a1 = a1;
      sp.y1 = y1;
      sp.c2 = c2;
      sp.hp2 = hp2;
      sp.a2 = a2;
      sp.y2 = y2;
      sp.c3 = c3;
      sp.c1h = c1h;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* roofingOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   RoofingStream roofingOpenAndFillInternal( double inReal[], int startIdx, int optInLPPeriod, int optInHPPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      RoofingStream sp = new RoofingStream(this);
      RetCode retCode = roofingOpenImpl(sp, inReal, startIdx, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ROOFING openAndFill", inReal.length, startIdx, roofingLookback(optInLPPeriod, optInHPPeriod));
      }
      throw streamFailure("ROOFING openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind roofingOpen (composition seam). */
   RoofingStream roofingOpenInternal( double inReal[], int startIdx, int optInLPPeriod, int optInHPPeriod )
   {
      RoofingStream sp = new RoofingStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = roofingOpenImpl(sp, inReal, startIdx, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ROOFING open", inReal.length, startIdx, roofingLookback(optInLPPeriod, optInHPPeriod));
      }
      throw streamFailure("ROOFING open", retCode);
   }
   /**
    * Open a live ROOFING stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#roofing} at that bar.
    * <p>The history must hold at least {@code roofingLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public RoofingStream roofingOpen( double inReal[], int optInLPPeriod, int optInHPPeriod )
   {
      requireArgument("ROOFING open", "inReal", inReal);
      requireHistory("ROOFING open", inReal.length);
      return roofingOpenInternal(inReal, 0, optInLPPeriod, optInHPPeriod);
   }
   /**
    * {@link Core#roofingOpen} that also fills the output array(s) bit-identically
    * to {@link Core#roofing} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link RoofingStream#outRange()}.
    */
   public RoofingStream roofingOpenAndFill( double inReal[], int optInLPPeriod, int optInHPPeriod, double outReal[] )
   {
      requireArgument("ROOFING openAndFill", "inReal", inReal);
      requireHistory("ROOFING openAndFill", inReal.length);
      int guardOutLen = openFillCount("ROOFING openAndFill", inReal.length, roofingLookback(optInLPPeriod, optInHPPeriod));
      requireLength("ROOFING openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("ROOFING openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return roofingOpenAndFillInternal(inReal, 0, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal);
   }
