/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JP       John Price <jp_talib@gcfl.net>
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  070203 JP     Initial.
 *  071326 MF,CC  O(period) per-bar rescan -> O(1) sliding-sum recurrence
 *                (numerics-changing). See issue #103.
 *  072026 MF,CC  Read the departing value before the output write so in-place
 *                (outReal==inReal) calls stay correct. See issue #130.
 *  082426 MF,CC  Fix #254. Re-anchor the running sums: every 32*period bars,
 *                and on the bar a large value leaves the window.
 *  122926 MF,CC  #780 The line is evaluated from the window mean, which leaves one
 *                divide per bar. Last digits move.
 */

   /**
    * Number of leading input bars {@link Core#linearregIntercept} consumes
    * before it can produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Window length of the regression (default 14; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int linearregInterceptLookback( int optInTimePeriod )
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
    * computed it a chart draws one output of {@link Core#linearregIntercept}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Window length of the regression (default 14; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int linearregInterceptDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( linearregInterceptLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode linearregInterceptImpl( int startIdx,
                                   int endIdx,
                                   double inReal[],
                                   int optInTimePeriod,
                                   MInteger outBegIdx,
                                   MInteger outNBElement,
                                   double outReal[] )
   {
      int outIdx;
      int today;
      int lookbackTotal;
      int trailingIdx;
      double SumX;
      double SumXY;
      double SumY;
      double SumXSqr;
      double Divisor;
      double slopeScale;
      int i;
      int j;
      int windowStart;
      int barsSinceReseed;
      double tempValue1;
      double tempValue2;
      double trailingValue;
      double weightedTrailing;
      double sumAbs;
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
      /* Linear Regression is a concept also known as the
       * "least squares method" or "best fit." Linear
       * Regression attempts to fit a straight line between
       * several data points in such a way that distance
       * between each data point and the line is minimized.
       *
       * For each point, a straight line over the specified
       * previous bar period is determined in terms
       * of y = b + m*x:
       *
       * TA_LINEARREG          : Returns b+m*(period-1)
       * TA_LINEARREG_SLOPE    : Returns 'm'
       * TA_LINEARREG_ANGLE    : Returns 'm' in degree.
       * TA_LINEARREG_INTERCEPT: Returns 'b'
       * TA_TSF                : Returns b+m*(period)
       */
      /* Adjust startIdx to account for the lookback period. */
      lookbackTotal = linearregInterceptLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      /* Index into the output. */
      today = startIdx;
      trailingIdx = startIdx - lookbackTotal;
      SumX = (double)optInTimePeriod * (optInTimePeriod - 1) * 0.5;
      SumXSqr = (double)optInTimePeriod * (optInTimePeriod - 1) * (2 * optInTimePeriod - 1) / 6.0;
      Divisor = SumX * SumX - optInTimePeriod * SumXSqr;
      /* The line passes through the window mean at its middle bar; the first bar is (n-1)/2 bars before it. */
      slopeScale = 0.5 * (optInTimePeriod - 1) / Divisor;
      /* Prime the two data-dependent window sums for the first output with a
       * one-time full-window scan. SumX/SumXSqr/Divisor are period-only constants;
       * SumY = sum of the window, SumXY = sum of i*value (i the reversed
       * 0..period-1 position).
       */
      SumXY = 0;
      SumY = 0;
      sumAbs = 0;
      for( i = optInTimePeriod; i-- != 0;  ) {
         tempValue1 = inReal[today - i];
         SumY += tempValue1;
         SumXY += (double)i * tempValue1;
         sumAbs += Math.abs(tempValue1);
      }
      barsSinceReseed = 32 * optInTimePeriod;
      trailingValue = inReal[trailingIdx];
      trailingIdx += 1;
      outReal[outIdx++] = SumY / (double)optInTimePeriod - slopeScale * (optInTimePeriod * SumXY - SumX * SumY);
      today += 1;
      /* Slide the window one bar at a time, keeping both sums in O(1): advancing
       * the window raises every retained value's weight by 1 (adds SumY) and drops
       * the departing value at full weight (subtracts period*trailingValue). Same
       * incremental identity as WMA/CORREL.
       * (perf #103 -- numerics-changing: running total vs per-bar fresh sum.)
       * Each departing value is read before the output write of the same bar:
       * with outReal==inReal (in-place, #130) that write lands on the cell the
       * next iteration departs from.
       */
      while( today <= endIdx ) {
         weightedTrailing = (double)optInTimePeriod * trailingValue;
         SumXY = SumXY + SumY - weightedTrailing;
         SumY = SumY - trailingValue + inReal[today];
         sumAbs = sumAbs - Math.abs(trailingValue) + Math.abs(inReal[today]);
         /* Re-anchor: rebuild both sums from the window itself. #103 left them as
          * running totals that are never rebuilt, so each bar's rounding joins a
          * residue no later bar can subtract -- unbounded in the length of the
          * call, and scaled by the largest value the sums have EVER held rather
          * than by what the window holds now. Two triggers, and they cover
          * different failures (issue #254):
          *
          *   - every 32*period bars, so a slow drift stays bounded however long
          *     the series runs. Same interval as TA_VAR / TA_CORREL / TA_BETA.
          *
          *   - when the value the window just dropped carries more weight than
          *     everything left in it. That is the one the interval cannot cover:
          *     one large print inflates the residue for up to 32*period bars
          *     after it is gone (measured 31x at period 5), and this rebuilds on
          *     the bar it leaves instead.
          *
          * The threshold compares two DEGREE-1 quantities, so it is 100 rather
          * than the 1e6 a degree-2 ratio would take. On ordinary prices it is ~1 and this
          * never fires; it is a compare, not work. The constant is 100 rather than
          * 10 because at 10 a zero-mean oscillator rebuilds on 8.8% of bars for no
          * measured accuracy gain.
          *
          * THE DENOMINATOR IS sumAbs, NOT SumY, AND THAT IS THE WHOLE POINT.
          * SumY is a CANCELLING sum: on a zero-mean window it collapses toward 0
          * while the departing value does not, so |weightedTrailing|/|SumY| is
          * unbounded and the rebuild fires on EVERY bar -- an alternating +/-1
          * series measured 10.9x slower at period 30, which is precisely the
          * O(n*period) cost #103 removed. Same shape of error as #242's absolute
          * guard on a quartic quantity: a ratio test is ill-posed when its
          * denominator can cancel. sumAbs is a sum of magnitudes, so it is 0 only
          * when every value in the window is 0 -- and then the numerator is 0 too
          * and the test is false. There is no window it can misjudge.
          *
          * It is also the RIGHT quantity on the merits, not just the safe one: a
          * fresh rebuild's own error is ~eps*sum|y|, so comparing the departing
          * term against sum|y| asks exactly "would rebuilding beat what we are
          * carrying?".
          *
          * Carrying it is free in practice. Measured on the shipped libta-lib.a it
          * costs nothing against the |SumY| form on a price series (1.541 vs 1.605
          * ns/bar at period 14) because the update is INDEPENDENT of the serial
          * SumXY -> SumY dependency chain and fills slots that were idle. The
          * rejected alternative -- keeping |SumY| and rate-limiting the trigger to
          * once per `period` bars -- bounded the cliff at 1.2x rather than removing
          * it, and silently dropped any print departing within `period` bars of a
          * rebuild (~3% of them).
          *
          * The scan walks the window oldest-first with the weight counting DOWN,
          * which is the priming scan's order and weighting -- so a reseeded bar is
          * bit-identical to the same bar computed by a call that started there.
          * That identity is the whole point: it is what the range-stability
          * contract measures.
          *
          * Reading the window is safe when outReal aliases inReal (#130): the
          * outputs written so far occupy [0, outIdx-1], and windowStart is
          * today-lookbackTotal, which is >= outIdx because startIdx was clamped
          * to at least lookbackTotal.
          */
         barsSinceReseed -= 1;
         if( barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sumAbs ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = today - lookbackTotal;
            SumY = 0;
            SumXY = 0;
            sumAbs = 0;
            tempValue2 = (double)lookbackTotal;
            for( j = windowStart; j <= today; j += 1 ) {
               tempValue1 = inReal[j];
               SumY += tempValue1;
               SumXY += tempValue2 * tempValue1;
               sumAbs += Math.abs(tempValue1);
               tempValue2 -= 1.0;
            }
         }
         /* The product stays a statement of its own, before the trailing read:
          * inline, V8 on arm64 swaps the two sums' registers on every bar.
          */
         tempValue1 = SumX * SumY;
         tempValue2 = SumY / (double)optInTimePeriod - slopeScale * (optInTimePeriod * SumXY - tempValue1);
         trailingValue = inReal[trailingIdx];
         trailingIdx += 1;
         outReal[outIdx++] = tempValue2;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode linearregInterceptImpl( int startIdx,
                                   int endIdx,
                                   float inReal[],
                                   int optInTimePeriod,
                                   MInteger outBegIdx,
                                   MInteger outNBElement,
                                   double outReal[] )
   {
      int outIdx;
      int today;
      int lookbackTotal;
      int trailingIdx;
      double SumX;
      double SumXY;
      double SumY;
      double SumXSqr;
      double Divisor;
      double slopeScale;
      int i;
      int j;
      int windowStart;
      int barsSinceReseed;
      double tempValue1;
      double tempValue2;
      double trailingValue;
      double weightedTrailing;
      double sumAbs;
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
      lookbackTotal = linearregInterceptLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      trailingIdx = startIdx - lookbackTotal;
      SumX = (double)optInTimePeriod * (optInTimePeriod - 1) * 0.5;
      SumXSqr = (double)optInTimePeriod * (optInTimePeriod - 1) * (2 * optInTimePeriod - 1) / 6.0;
      Divisor = SumX * SumX - optInTimePeriod * SumXSqr;
      slopeScale = 0.5 * (optInTimePeriod - 1) / Divisor;
      SumXY = 0;
      SumY = 0;
      sumAbs = 0;
      for( i = optInTimePeriod; i-- != 0;  ) {
         tempValue1 = (double)inReal[today - i];
         SumY += tempValue1;
         SumXY += (double)i * tempValue1;
         sumAbs += Math.abs(tempValue1);
      }
      barsSinceReseed = 32 * optInTimePeriod;
      trailingValue = (double)inReal[trailingIdx];
      trailingIdx += 1;
      outReal[outIdx++] = SumY / (double)optInTimePeriod - slopeScale * (optInTimePeriod * SumXY - SumX * SumY);
      today += 1;
      while( today <= endIdx ) {
         weightedTrailing = (double)optInTimePeriod * trailingValue;
         SumXY = SumXY + SumY - weightedTrailing;
         SumY = SumY - trailingValue + (double)inReal[today];
         sumAbs = sumAbs - Math.abs(trailingValue) + Math.abs((double)inReal[today]);
         barsSinceReseed -= 1;
         if( barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sumAbs ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = today - lookbackTotal;
            SumY = 0;
            SumXY = 0;
            sumAbs = 0;
            tempValue2 = (double)lookbackTotal;
            for( j = windowStart; j <= today; j += 1 ) {
               tempValue1 = (double)inReal[j];
               SumY += tempValue1;
               SumXY += tempValue2 * tempValue1;
               sumAbs += Math.abs(tempValue1);
               tempValue2 -= 1.0;
            }
         }
         tempValue1 = SumX * SumY;
         tempValue2 = SumY / (double)optInTimePeriod - slopeScale * (optInTimePeriod * SumXY - tempValue1);
         trailingValue = (double)inReal[trailingIdx];
         trailingIdx += 1;
         outReal[outIdx++] = tempValue2;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Returns the y-intercept (b) of the least-squares regression line fitted
    * over the last optInTimePeriod values. Part of the linear-regression family
    * (LINEARREG, SLOPE, ANGLE, TSF).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/linearreg_intercept">ta-lib.org/functions/linearreg_intercept</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#linearregInterceptLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input series to regress.
    * @param optInTimePeriod Window length of the regression (default 14; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Intercept b of the fitted line at each bar. Must hold at
    *        least {@code endIdx - max(startIdx, linearregInterceptLookback(...)) + 1}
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
    * @see Core#linearreg
    * @see Core#linearregSlope
    * @see Core#linearregAngle
    * @see Core#tsf
    */
   public OutRange linearregIntercept( int startIdx,
                                       int endIdx,
                                       double inReal[],
                                       int optInTimePeriod,
                                       double outReal[] )
   {
      requireIndexRange("LINEARREG_INTERCEPT", startIdx, endIdx);
      int guardStart = clampedStart("LINEARREG_INTERCEPT", startIdx, linearregInterceptLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("LINEARREG_INTERCEPT", "inReal", inReal, guardInLen);
      requireLength("LINEARREG_INTERCEPT", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = linearregInterceptImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("LINEARREG_INTERCEPT", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Returns the y-intercept (b) of the least-squares regression line fitted
    * over the last optInTimePeriod values. Part of the linear-regression family
    * (LINEARREG, SLOPE, ANGLE, TSF).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/linearreg_intercept">ta-lib.org/functions/linearreg_intercept</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#linearregInterceptLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input series to regress.
    * @param optInTimePeriod Window length of the regression (default 14; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Intercept b of the fitted line at each bar. Must hold at
    *        least {@code endIdx - max(startIdx, linearregInterceptLookback(...)) + 1}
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
    * @see Core#linearreg
    * @see Core#linearregSlope
    * @see Core#linearregAngle
    * @see Core#tsf
    */
   public OutRange linearregIntercept( int startIdx,
                                       int endIdx,
                                       float inReal[],
                                       int optInTimePeriod,
                                       double outReal[] )
   {
      requireIndexRange("LINEARREG_INTERCEPT", startIdx, endIdx);
      int guardStart = clampedStart("LINEARREG_INTERCEPT", startIdx, linearregInterceptLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("LINEARREG_INTERCEPT", "inReal", inReal, guardInLen);
      requireLength("LINEARREG_INTERCEPT", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = linearregInterceptImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("LINEARREG_INTERCEPT", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live LINEARREG_INTERCEPT stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#linearregIntercept} over the same series.
    * Open with {@link Core#linearregInterceptOpen}; there is no close — the handle is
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
   public static final class LinearregInterceptStream {
      private double optInTimePeriodReal;
      private int lookbackTotal;
      private double lookbackTotalReal;
      private int trailingIdx;
      private double SumX;
      private double SumXY;
      private double SumY;
      private double slopeScale;
      private int barsSinceReseed;
      private double trailingValue;
      private double sumAbs;
      private int j;
      private int today;
      private int xMask;
      private double[] x_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private LinearregInterceptStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#linearregIntercept} reports over the same bars: the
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
            throw failure("LINEARREG_INTERCEPT advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private LinearregInterceptStream( LinearregInterceptStream other ) {
         this.optInTimePeriodReal = other.optInTimePeriodReal;
         this.lookbackTotal = other.lookbackTotal;
         this.lookbackTotalReal = other.lookbackTotalReal;
         this.trailingIdx = other.trailingIdx;
         this.SumX = other.SumX;
         this.SumXY = other.SumXY;
         this.SumY = other.SumY;
         this.slopeScale = other.slopeScale;
         this.barsSinceReseed = other.barsSinceReseed;
         this.trailingValue = other.trailingValue;
         this.sumAbs = other.sumAbs;
         this.j = other.j;
         this.today = other.today;
         this.xMask = other.xMask;
         this.x_inReal = other.x_inReal.clone();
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
            throw failure("LINEARREG_INTERCEPT update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("LINEARREG_INTERCEPT update", "inReal");
         Core.linearregInterceptStepImpl(this, inReal);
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
            throw nonFiniteBar("LINEARREG_INTERCEPT peek", "inReal");
         LinearregInterceptStream sp = this;
         int windowStart;
         double tempValue1;
         double tempValue2;
         double weightedTrailing;
         double SumXY = sp.SumXY;
         double SumY = sp.SumY;
         int barsSinceReseed = sp.barsSinceReseed;
         double cur_outReal;
         int j;
         double sumAbs = sp.sumAbs;
         int trailingIdx = sp.trailingIdx;
         double trailingValue = sp.trailingValue;
         int pkSlot0;
         double pkVal0;
         pkSlot0 = sp.today & sp.xMask;
         pkVal0 = inReal;
         weightedTrailing = sp.optInTimePeriodReal * trailingValue;
         SumXY = SumXY + SumY - weightedTrailing;
         SumY = SumY - trailingValue + pkVal0;
         sumAbs = sumAbs - Math.abs(trailingValue) + Math.abs(pkVal0);
         /* Re-anchor: rebuild both sums from the window itself. #103 left them as
          * running totals that are never rebuilt, so each bar's rounding joins a
          * residue no later bar can subtract -- unbounded in the length of the
          * call, and scaled by the largest value the sums have EVER held rather
          * than by what the window holds now. Two triggers, and they cover
          * different failures (issue #254):
          *
          *   - every 32*period bars, so a slow drift stays bounded however long
          *     the series runs. Same interval as TA_VAR / TA_CORREL / TA_BETA.
          *
          *   - when the value the window just dropped carries more weight than
          *     everything left in it. That is the one the interval cannot cover:
          *     one large print inflates the residue for up to 32*period bars
          *     after it is gone (measured 31x at period 5), and this rebuilds on
          *     the bar it leaves instead.
          *
          * The threshold compares two DEGREE-1 quantities, so it is 100 rather
          * than the 1e6 a degree-2 ratio would take. On ordinary prices it is ~1 and this
          * never fires; it is a compare, not work. The constant is 100 rather than
          * 10 because at 10 a zero-mean oscillator rebuilds on 8.8% of bars for no
          * measured accuracy gain.
          *
          * THE DENOMINATOR IS sumAbs, NOT SumY, AND THAT IS THE WHOLE POINT.
          * SumY is a CANCELLING sum: on a zero-mean window it collapses toward 0
          * while the departing value does not, so |weightedTrailing|/|SumY| is
          * unbounded and the rebuild fires on EVERY bar -- an alternating +/-1
          * series measured 10.9x slower at period 30, which is precisely the
          * O(n*period) cost #103 removed. Same shape of error as #242's absolute
          * guard on a quartic quantity: a ratio test is ill-posed when its
          * denominator can cancel. sumAbs is a sum of magnitudes, so it is 0 only
          * when every value in the window is 0 -- and then the numerator is 0 too
          * and the test is false. There is no window it can misjudge.
          *
          * It is also the RIGHT quantity on the merits, not just the safe one: a
          * fresh rebuild's own error is ~eps*sum|y|, so comparing the departing
          * term against sum|y| asks exactly "would rebuilding beat what we are
          * carrying?".
          *
          * Carrying it is free in practice. Measured on the shipped libta-lib.a it
          * costs nothing against the |SumY| form on a price series (1.541 vs 1.605
          * ns/bar at period 14) because the update is INDEPENDENT of the serial
          * SumXY -> SumY dependency chain and fills slots that were idle. The
          * rejected alternative -- keeping |SumY| and rate-limiting the trigger to
          * once per `period` bars -- bounded the cliff at 1.2x rather than removing
          * it, and silently dropped any print departing within `period` bars of a
          * rebuild (~3% of them).
          *
          * The scan walks the window oldest-first with the weight counting DOWN,
          * which is the priming scan's order and weighting -- so a reseeded bar is
          * bit-identical to the same bar computed by a call that started there.
          * That identity is the whole point: it is what the range-stability
          * contract measures.
          *
          * Reading the window is safe when outReal aliases inReal (#130): the
          * outputs written so far occupy [0, outIdx-1], and windowStart is
          * today-lookbackTotal, which is >= outIdx because startIdx was clamped
          * to at least lookbackTotal.
          */
         barsSinceReseed -= 1;
         if( barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sumAbs ) {
            windowStart = sp.today - sp.lookbackTotal;
            SumY = 0;
            SumXY = 0;
            sumAbs = 0;
            tempValue2 = sp.lookbackTotalReal;
            for( j = windowStart; j <= sp.today; j += 1 ) {
               tempValue1 = ((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
               SumY += tempValue1;
               SumXY += tempValue2 * tempValue1;
               sumAbs += Math.abs(tempValue1);
               tempValue2 -= 1.0;
            }
         }
         /* The product stays a statement of its own, before the trailing read:
          * inline, V8 on arm64 swaps the two sums' registers on every bar.
          */
         tempValue1 = sp.SumX * SumY;
         tempValue2 = SumY / sp.optInTimePeriodReal - sp.slopeScale * (sp.optInTimePeriodReal * SumXY - tempValue1);
         trailingIdx += 1;
         cur_outReal = tempValue2;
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
      public LinearregInterceptStream clone() {
         return new LinearregInterceptStream(this);
      }
   }
   private static void linearregInterceptStepImpl( LinearregInterceptStream sp, double inReal )
   {
      int windowStart;
      double tempValue1;
      double tempValue2;
      double weightedTrailing;
      sp.x_inReal[sp.today & sp.xMask] = inReal;
      weightedTrailing = sp.optInTimePeriodReal * sp.trailingValue;
      sp.SumXY = sp.SumXY + sp.SumY - weightedTrailing;
      sp.SumY = sp.SumY - sp.trailingValue + sp.x_inReal[sp.today & sp.xMask];
      sp.sumAbs = sp.sumAbs - Math.abs(sp.trailingValue) + Math.abs(sp.x_inReal[sp.today & sp.xMask]);
      /* Re-anchor: rebuild both sums from the window itself. #103 left them as
       * running totals that are never rebuilt, so each bar's rounding joins a
       * residue no later bar can subtract -- unbounded in the length of the
       * call, and scaled by the largest value the sums have EVER held rather
       * than by what the window holds now. Two triggers, and they cover
       * different failures (issue #254):
       *
       *   - every 32*period bars, so a slow drift stays bounded however long
       *     the series runs. Same interval as TA_VAR / TA_CORREL / TA_BETA.
       *
       *   - when the value the window just dropped carries more weight than
       *     everything left in it. That is the one the interval cannot cover:
       *     one large print inflates the residue for up to 32*period bars
       *     after it is gone (measured 31x at period 5), and this rebuilds on
       *     the bar it leaves instead.
       *
       * The threshold compares two DEGREE-1 quantities, so it is 100 rather
       * than the 1e6 a degree-2 ratio would take. On ordinary prices it is ~1 and this
       * never fires; it is a compare, not work. The constant is 100 rather than
       * 10 because at 10 a zero-mean oscillator rebuilds on 8.8% of bars for no
       * measured accuracy gain.
       *
       * THE DENOMINATOR IS sumAbs, NOT SumY, AND THAT IS THE WHOLE POINT.
       * SumY is a CANCELLING sum: on a zero-mean window it collapses toward 0
       * while the departing value does not, so |weightedTrailing|/|SumY| is
       * unbounded and the rebuild fires on EVERY bar -- an alternating +/-1
       * series measured 10.9x slower at period 30, which is precisely the
       * O(n*period) cost #103 removed. Same shape of error as #242's absolute
       * guard on a quartic quantity: a ratio test is ill-posed when its
       * denominator can cancel. sumAbs is a sum of magnitudes, so it is 0 only
       * when every value in the window is 0 -- and then the numerator is 0 too
       * and the test is false. There is no window it can misjudge.
       *
       * It is also the RIGHT quantity on the merits, not just the safe one: a
       * fresh rebuild's own error is ~eps*sum|y|, so comparing the departing
       * term against sum|y| asks exactly "would rebuilding beat what we are
       * carrying?".
       *
       * Carrying it is free in practice. Measured on the shipped libta-lib.a it
       * costs nothing against the |SumY| form on a price series (1.541 vs 1.605
       * ns/bar at period 14) because the update is INDEPENDENT of the serial
       * SumXY -> SumY dependency chain and fills slots that were idle. The
       * rejected alternative -- keeping |SumY| and rate-limiting the trigger to
       * once per `period` bars -- bounded the cliff at 1.2x rather than removing
       * it, and silently dropped any print departing within `period` bars of a
       * rebuild (~3% of them).
       *
       * The scan walks the window oldest-first with the weight counting DOWN,
       * which is the priming scan's order and weighting -- so a reseeded bar is
       * bit-identical to the same bar computed by a call that started there.
       * That identity is the whole point: it is what the range-stability
       * contract measures.
       *
       * Reading the window is safe when outReal aliases inReal (#130): the
       * outputs written so far occupy [0, outIdx-1], and windowStart is
       * today-lookbackTotal, which is >= outIdx because startIdx was clamped
       * to at least lookbackTotal.
       */
      sp.barsSinceReseed -= 1;
      if( sp.barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sp.sumAbs ) {
         sp.barsSinceReseed = 32 * (int)sp.optInTimePeriodReal;
         windowStart = sp.today - sp.lookbackTotal;
         sp.SumY = 0;
         sp.SumXY = 0;
         sp.sumAbs = 0;
         tempValue2 = sp.lookbackTotalReal;
         for( sp.j = windowStart; sp.j <= sp.today; sp.j += 1 ) {
            tempValue1 = sp.x_inReal[sp.j & sp.xMask];
            sp.SumY += tempValue1;
            sp.SumXY += tempValue2 * tempValue1;
            sp.sumAbs += Math.abs(tempValue1);
            tempValue2 -= 1.0;
         }
      }
      /* The product stays a statement of its own, before the trailing read:
       * inline, V8 on arm64 swaps the two sums' registers on every bar.
       */
      tempValue1 = sp.SumX * sp.SumY;
      tempValue2 = sp.SumY / sp.optInTimePeriodReal - sp.slopeScale * (sp.optInTimePeriodReal * sp.SumXY - tempValue1);
      sp.trailingValue = sp.x_inReal[sp.trailingIdx & sp.xMask];
      sp.trailingIdx += 1;
      sp.cur_outReal = tempValue2;
      sp.today += 1;
   }
   private RetCode linearregInterceptOpenImpl( LinearregInterceptStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int outIdx;
      int today;
      int lookbackTotal;
      int trailingIdx;
      double SumX;
      double SumXY;
      double SumY;
      double SumXSqr;
      double Divisor;
      double slopeScale;
      int i;
      int j = 0;
      int windowStart = 0;
      int barsSinceReseed;
      double tempValue1 = 0;
      double tempValue2 = 0;
      double trailingValue;
      double weightedTrailing = 0;
      double sumAbs;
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
      /* Linear Regression is a concept also known as the
       * "least squares method" or "best fit." Linear
       * Regression attempts to fit a straight line between
       * several data points in such a way that distance
       * between each data point and the line is minimized.
       *
       * For each point, a straight line over the specified
       * previous bar period is determined in terms
       * of y = b + m*x:
       *
       * TA_LINEARREG          : Returns b+m*(period-1)
       * TA_LINEARREG_SLOPE    : Returns 'm'
       * TA_LINEARREG_ANGLE    : Returns 'm' in degree.
       * TA_LINEARREG_INTERCEPT: Returns 'b'
       * TA_TSF                : Returns b+m*(period)
       */
      /* Adjust startIdx to account for the lookback period. */
      lookbackTotal = linearregInterceptLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      /* Index into the output. */
      today = startIdx;
      trailingIdx = startIdx - lookbackTotal;
      SumX = (double)optInTimePeriod * (optInTimePeriod - 1) * 0.5;
      SumXSqr = (double)optInTimePeriod * (optInTimePeriod - 1) * (2 * optInTimePeriod - 1) / 6.0;
      Divisor = SumX * SumX - optInTimePeriod * SumXSqr;
      /* The line passes through the window mean at its middle bar; the first bar is (n-1)/2 bars before it. */
      slopeScale = 0.5 * (optInTimePeriod - 1) / Divisor;
      /* Prime the two data-dependent window sums for the first output with a
       * one-time full-window scan. SumX/SumXSqr/Divisor are period-only constants;
       * SumY = sum of the window, SumXY = sum of i*value (i the reversed
       * 0..period-1 position).
       */
      SumXY = 0;
      SumY = 0;
      sumAbs = 0;
      for( i = optInTimePeriod; i-- != 0;  ) {
         tempValue1 = inReal[today - i];
         SumY += tempValue1;
         SumXY += (double)i * tempValue1;
         sumAbs += Math.abs(tempValue1);
      }
      barsSinceReseed = 32 * optInTimePeriod;
      trailingValue = inReal[trailingIdx];
      trailingIdx += 1;
      outReal[outIdx++ * outStride] = SumY / (double)optInTimePeriod - slopeScale * (optInTimePeriod * SumXY - SumX * SumY);
      today += 1;
      /* Slide the window one bar at a time, keeping both sums in O(1): advancing
       * the window raises every retained value's weight by 1 (adds SumY) and drops
       * the departing value at full weight (subtracts period*trailingValue). Same
       * incremental identity as WMA/CORREL.
       * (perf #103 -- numerics-changing: running total vs per-bar fresh sum.)
       * Each departing value is read before the output write of the same bar:
       * with outReal==inReal (in-place, #130) that write lands on the cell the
       * next iteration departs from.
       */
      while( today <= endIdx ) {
         weightedTrailing = (double)optInTimePeriod * trailingValue;
         SumXY = SumXY + SumY - weightedTrailing;
         SumY = SumY - trailingValue + inReal[today];
         sumAbs = sumAbs - Math.abs(trailingValue) + Math.abs(inReal[today]);
         /* Re-anchor: rebuild both sums from the window itself. #103 left them as
          * running totals that are never rebuilt, so each bar's rounding joins a
          * residue no later bar can subtract -- unbounded in the length of the
          * call, and scaled by the largest value the sums have EVER held rather
          * than by what the window holds now. Two triggers, and they cover
          * different failures (issue #254):
          *
          *   - every 32*period bars, so a slow drift stays bounded however long
          *     the series runs. Same interval as TA_VAR / TA_CORREL / TA_BETA.
          *
          *   - when the value the window just dropped carries more weight than
          *     everything left in it. That is the one the interval cannot cover:
          *     one large print inflates the residue for up to 32*period bars
          *     after it is gone (measured 31x at period 5), and this rebuilds on
          *     the bar it leaves instead.
          *
          * The threshold compares two DEGREE-1 quantities, so it is 100 rather
          * than the 1e6 a degree-2 ratio would take. On ordinary prices it is ~1 and this
          * never fires; it is a compare, not work. The constant is 100 rather than
          * 10 because at 10 a zero-mean oscillator rebuilds on 8.8% of bars for no
          * measured accuracy gain.
          *
          * THE DENOMINATOR IS sumAbs, NOT SumY, AND THAT IS THE WHOLE POINT.
          * SumY is a CANCELLING sum: on a zero-mean window it collapses toward 0
          * while the departing value does not, so |weightedTrailing|/|SumY| is
          * unbounded and the rebuild fires on EVERY bar -- an alternating +/-1
          * series measured 10.9x slower at period 30, which is precisely the
          * O(n*period) cost #103 removed. Same shape of error as #242's absolute
          * guard on a quartic quantity: a ratio test is ill-posed when its
          * denominator can cancel. sumAbs is a sum of magnitudes, so it is 0 only
          * when every value in the window is 0 -- and then the numerator is 0 too
          * and the test is false. There is no window it can misjudge.
          *
          * It is also the RIGHT quantity on the merits, not just the safe one: a
          * fresh rebuild's own error is ~eps*sum|y|, so comparing the departing
          * term against sum|y| asks exactly "would rebuilding beat what we are
          * carrying?".
          *
          * Carrying it is free in practice. Measured on the shipped libta-lib.a it
          * costs nothing against the |SumY| form on a price series (1.541 vs 1.605
          * ns/bar at period 14) because the update is INDEPENDENT of the serial
          * SumXY -> SumY dependency chain and fills slots that were idle. The
          * rejected alternative -- keeping |SumY| and rate-limiting the trigger to
          * once per `period` bars -- bounded the cliff at 1.2x rather than removing
          * it, and silently dropped any print departing within `period` bars of a
          * rebuild (~3% of them).
          *
          * The scan walks the window oldest-first with the weight counting DOWN,
          * which is the priming scan's order and weighting -- so a reseeded bar is
          * bit-identical to the same bar computed by a call that started there.
          * That identity is the whole point: it is what the range-stability
          * contract measures.
          *
          * Reading the window is safe when outReal aliases inReal (#130): the
          * outputs written so far occupy [0, outIdx-1], and windowStart is
          * today-lookbackTotal, which is >= outIdx because startIdx was clamped
          * to at least lookbackTotal.
          */
         barsSinceReseed -= 1;
         if( barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sumAbs ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = today - lookbackTotal;
            SumY = 0;
            SumXY = 0;
            sumAbs = 0;
            tempValue2 = (double)lookbackTotal;
            for( j = windowStart; j <= today; j += 1 ) {
               tempValue1 = inReal[j];
               SumY += tempValue1;
               SumXY += tempValue2 * tempValue1;
               sumAbs += Math.abs(tempValue1);
               tempValue2 -= 1.0;
            }
         }
         /* The product stays a statement of its own, before the trailing read:
          * inline, V8 on arm64 swaps the two sums' registers on every bar.
          */
         tempValue1 = SumX * SumY;
         tempValue2 = SumY / (double)optInTimePeriod - slopeScale * (optInTimePeriod * SumXY - tempValue1);
         trailingValue = inReal[trailingIdx];
         trailingIdx += 1;
         outReal[outIdx++ * outStride] = tempValue2;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int capX = today - trailingIdx + 1;
      if( capX < 1 || capX > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int physX = 1;
      while( physX < capX ) {
         physX <<= 1;
      }
      double[] capX_inReal = new double[physX];
      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {
         capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
      }
      sp.optInTimePeriodReal = optInTimePeriod;
      sp.lookbackTotal = lookbackTotal;
      sp.lookbackTotalReal = lookbackTotal;
      sp.trailingIdx = trailingIdx;
      sp.SumX = SumX;
      sp.SumXY = SumXY;
      sp.SumY = SumY;
      sp.slopeScale = slopeScale;
      sp.barsSinceReseed = barsSinceReseed;
      sp.trailingValue = trailingValue;
      sp.sumAbs = sumAbs;
      sp.j = j;
      sp.today = today;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* linearregInterceptOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   LinearregInterceptStream linearregInterceptOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      LinearregInterceptStream sp = new LinearregInterceptStream();
      RetCode retCode = linearregInterceptOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("LINEARREG_INTERCEPT openAndFill", inReal.length, startIdx, linearregInterceptLookback(optInTimePeriod));
      }
      throw streamFailure("LINEARREG_INTERCEPT openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind linearregInterceptOpen (composition seam). */
   LinearregInterceptStream linearregInterceptOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      LinearregInterceptStream sp = new LinearregInterceptStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = linearregInterceptOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("LINEARREG_INTERCEPT open", inReal.length, startIdx, linearregInterceptLookback(optInTimePeriod));
      }
      throw streamFailure("LINEARREG_INTERCEPT open", retCode);
   }
   /**
    * Open a live LINEARREG_INTERCEPT stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#linearregIntercept} at that bar.
    * <p>The history must hold at least {@code linearregInterceptLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public LinearregInterceptStream linearregInterceptOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("LINEARREG_INTERCEPT open", "inReal", inReal);
      requireHistory("LINEARREG_INTERCEPT open", inReal.length);
      return linearregInterceptOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#linearregInterceptOpen} that also fills the output array(s) bit-identically
    * to {@link Core#linearregIntercept} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link LinearregInterceptStream#outRange()}.
    */
   public LinearregInterceptStream linearregInterceptOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("LINEARREG_INTERCEPT openAndFill", "inReal", inReal);
      requireHistory("LINEARREG_INTERCEPT openAndFill", inReal.length);
      int guardOutLen = openFillCount("LINEARREG_INTERCEPT openAndFill", inReal.length, linearregInterceptLookback(optInTimePeriod));
      requireLength("LINEARREG_INTERCEPT openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("LINEARREG_INTERCEPT openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return linearregInterceptOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
