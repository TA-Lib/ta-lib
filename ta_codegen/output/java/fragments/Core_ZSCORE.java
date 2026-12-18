/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JS       jseiden12
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 JS,CC  First version (#685).
 */

   /**
    * Number of leading input bars {@link Core#zscore} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of trailing values in the window, the
    *        current one included (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int zscoreLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#zscore}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of trailing values in the window, the
    *        current one included (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int zscoreDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( zscoreLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode zscoreImpl( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      double x;
      double numer;
      double tempReal;
      double shift;
      double periodTotal1;
      double periodTotal2;
      double meanValue1;
      double variance;
      double invPeriod;
      double peakTotal2;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Identify the minimum number of price bar needed to calculate
       * at least one output.
       */
      nbInitialElementNeeded = optInTimePeriod - 1;
      /* Move up the start index if there is not enough initial data. */
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      invPeriod = 1.0 / (double)optInTimePeriod;
      /* Measure deviations against a shift near the window: the running sums
       * periodTotal1 = sum(inReal-shift) and periodTotal2 = sum((inReal-shift)^2)
       * stay at variance scale, so variance = periodTotal2/period - mean^2 no longer
       * subtracts two ~mean^2 quantities. Anchor the shift to the first window value.
       */
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = inReal[trailingIdx];
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         tempReal = inReal[j] - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
      }
      /* inReal and outReal may be the same buffer: each trailing value is consumed
       * before its slot is overwritten by the output.
       */
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      do {
         /* Add the incoming value, measured against the shift. */
         x = inReal[i];
         tempReal = x - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanValue1 = periodTotal1 * invPeriod;
         variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
         /* Form the numerator from the shifted value, as the sums are: x minus
          * a rounded mean loses the digits a low-spread series has, and dividing
          * by a small deviation turns that loss into the result's relative error.
          */
         numer = x - shift - meanValue1;
         /* Remove the trailing value (prepares the next window). */
         tempReal = inReal[trailingIdx] - shift;
         periodTotal1 -= tempReal;
         tempReal *= tempReal;
         periodTotal2 -= tempReal;
         trailingIdx += 1;
         /* Rebuild with a fresh two-pass when the variance has shrunk below 1e-6
          * of the LARGEST mean squared deviation held since the last rebuild, or at
          * least every 32 windows. Measure against that peak, not the current sum:
          * the rounding the running sums carry scales with the peak, so once a
          * series settles back near the shift, or an outlier leaves the window,
          * the current sum holds nothing but that rounding. The collapse is seen
          * on the first bar whose sums carry it, and the rebuild recomputes that
          * bar.
          */
         barsSinceReseed -= 1;
         if( variance < 0.000001 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += inReal[j];
            }
            shift = tempReal * invPeriod;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal = inReal[j] - shift;
               periodTotal1 += tempReal;
               tempReal *= tempReal;
               periodTotal2 += tempReal;
            }
            meanValue1 = periodTotal1 * invPeriod;
            variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            /* A window flat to within the rounding of its own mean leaves the
             * variance at that rounding, which would fire the trigger again on
             * every bar. Anchored on one of its own values it cannot: the variance
             * is then at least 1/(2n) of the mean square it is extracted from.
             */
            if( variance < 0.000001 * (periodTotal2 * invPeriod) ) {
               shift = inReal[i];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  tempReal = inReal[j] - shift;
                  periodTotal1 += tempReal;
                  tempReal *= tempReal;
                  periodTotal2 += tempReal;
               }
               meanValue1 = periodTotal1 * invPeriod;
               variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            }
            /* Before the re-remove below: the peak must hold the whole window. */
            peakTotal2 = periodTotal2;
            /* After the re-anchor a window with any spread sits orders above this
             * floor, so it catches only a variance that rounding left at or below
             * 0. That keeps the variance non-negative, so the square root below
             * needs no guard (#243). A negative variance always gets here: the
             * peak is never negative, so the trigger fires on it.
             */
            if( variance < 0.000000000001 * (periodTotal2 * invPeriod) ) {
               variance = 0.0;
            }
            numer = x - shift - meanValue1;
            /* Re-remove the trailing value under the new shift so the carried state
             * matches the non-reseed path.
             */
            tempReal = inReal[windowStart] - shift;
            periodTotal1 -= tempReal;
            tempReal *= tempReal;
            periodTotal2 -= tempReal;
         }
         /* Test the computed variance exactly, never against an epsilon band: an
          * absolute band zeroes the windows of a low-priced or low-spread series
          * that fall below it.
          */
         outReal[outIdx++] = (variance == 0.0) ? 0.0 : numer / Math.sqrt(variance);
         i += 1;
      } while( i <= endIdx );
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode zscoreImpl( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      double x;
      double numer;
      double tempReal;
      double shift;
      double periodTotal1;
      double periodTotal2;
      double meanValue1;
      double variance;
      double invPeriod;
      double peakTotal2;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      invPeriod = 1.0 / (double)optInTimePeriod;
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = (double)inReal[trailingIdx];
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         tempReal = (double)inReal[j] - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      do {
         x = (double)inReal[i];
         tempReal = x - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanValue1 = periodTotal1 * invPeriod;
         variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
         numer = x - shift - meanValue1;
         tempReal = (double)inReal[trailingIdx] - shift;
         periodTotal1 -= tempReal;
         tempReal *= tempReal;
         periodTotal2 -= tempReal;
         trailingIdx += 1;
         barsSinceReseed -= 1;
         if( variance < 0.000001 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += (double)inReal[j];
            }
            shift = tempReal * invPeriod;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal = (double)inReal[j] - shift;
               periodTotal1 += tempReal;
               tempReal *= tempReal;
               periodTotal2 += tempReal;
            }
            meanValue1 = periodTotal1 * invPeriod;
            variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            if( variance < 0.000001 * (periodTotal2 * invPeriod) ) {
               shift = (double)inReal[i];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  tempReal = (double)inReal[j] - shift;
                  periodTotal1 += tempReal;
                  tempReal *= tempReal;
                  periodTotal2 += tempReal;
               }
               meanValue1 = periodTotal1 * invPeriod;
               variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            }
            peakTotal2 = periodTotal2;
            if( variance < 0.000000000001 * (periodTotal2 * invPeriod) ) {
               variance = 0.0;
            }
            numer = x - shift - meanValue1;
            tempReal = (double)inReal[windowStart] - shift;
            periodTotal1 -= tempReal;
            tempReal *= tempReal;
            periodTotal2 -= tempReal;
         }
         outReal[outIdx++] = (variance == 0.0) ? 0.0 : numer / Math.sqrt(variance);
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * How many standard deviations the value sits above or below the mean of its
    * own trailing window: the rolling standard score. Above 0 the value is
    * above its mean, below 0 under it. With the population deviation, +2, 0 and
    * -2 fall on the upper 2-deviation Bollinger Band, its middle band and the
    * lower band.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/zscore">ta-lib.org/functions/zscore</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The deviation is the population one (divides by the period). The z-score built on the sample deviation is this value times sqrt((n-1)/n).</li>
    * <li>Same z as {@code (x - SMA) / STDDEV}, computed from each value's deviation from the window mean rather than by subtracting a separately rounded moving average, so it agrees to rounding on ordinary prices and stays accurate when the spread is tiny relative to the price level.</li>
    * <li>Applied to volume it is the volume z-score some scanners call relative volume. {@code RVOL} is a different statistic: a ratio to the trailing mean volume, with no deviation.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#zscoreLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input data series.
    * @param optInTimePeriod Number of trailing values in the window, the
    *        current one included (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Standard score of the value in its trailing window, or 0
    *        where the window has no spread. Must hold at least
    *        {@code endIdx - max(startIdx, zscoreLookback(...)) + 1} values, and never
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
    * @see Core#percentb
    * @see Core#bbands
    * @see Core#rvol
    */
   public OutRange zscore( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("ZSCORE", startIdx, endIdx);
      int guardStart = clampedStart("ZSCORE", startIdx, zscoreLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ZSCORE", "inReal", inReal, guardInLen);
      requireLength("ZSCORE", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = zscoreImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ZSCORE", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * How many standard deviations the value sits above or below the mean of its
    * own trailing window: the rolling standard score. Above 0 the value is
    * above its mean, below 0 under it. With the population deviation, +2, 0 and
    * -2 fall on the upper 2-deviation Bollinger Band, its middle band and the
    * lower band.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/zscore">ta-lib.org/functions/zscore</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The deviation is the population one (divides by the period). The z-score built on the sample deviation is this value times sqrt((n-1)/n).</li>
    * <li>Same z as {@code (x - SMA) / STDDEV}, computed from each value's deviation from the window mean rather than by subtracting a separately rounded moving average, so it agrees to rounding on ordinary prices and stays accurate when the spread is tiny relative to the price level.</li>
    * <li>Applied to volume it is the volume z-score some scanners call relative volume. {@code RVOL} is a different statistic: a ratio to the trailing mean volume, with no deviation.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#zscoreLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input data series.
    * @param optInTimePeriod Number of trailing values in the window, the
    *        current one included (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Standard score of the value in its trailing window, or 0
    *        where the window has no spread. Must hold at least
    *        {@code endIdx - max(startIdx, zscoreLookback(...)) + 1} values, and never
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
    * @see Core#percentb
    * @see Core#bbands
    * @see Core#rvol
    */
   public OutRange zscore( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("ZSCORE", startIdx, endIdx);
      int guardStart = clampedStart("ZSCORE", startIdx, zscoreLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ZSCORE", "inReal", inReal, guardInLen);
      requireLength("ZSCORE", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = zscoreImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ZSCORE", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ZSCORE stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#zscore} over the same series.
    * Open with {@link Core#zscoreOpen}; there is no close — the handle is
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
   public static final class ZscoreStream {
      private Core core;
      private int optInTimePeriod;
      private double shift;
      private double periodTotal1;
      private double periodTotal2;
      private double invPeriod;
      private double peakTotal2;
      private int trailingIdx;
      private int nbInitialElementNeeded;
      private int barsSinceReseed;
      private int j;
      private int windowStart;
      private int i;
      private int xMask;
      private double[] x_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private ZscoreStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#zscore} reports over the same bars: the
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
            throw failure("ZSCORE advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private ZscoreStream( ZscoreStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.shift = other.shift;
         this.periodTotal1 = other.periodTotal1;
         this.periodTotal2 = other.periodTotal2;
         this.invPeriod = other.invPeriod;
         this.peakTotal2 = other.peakTotal2;
         this.trailingIdx = other.trailingIdx;
         this.nbInitialElementNeeded = other.nbInitialElementNeeded;
         this.barsSinceReseed = other.barsSinceReseed;
         this.j = other.j;
         this.windowStart = other.windowStart;
         this.i = other.i;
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
            throw failure("ZSCORE update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("ZSCORE update", "inReal");
         core.zscoreStepImpl(this, inReal);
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
            throw nonFiniteBar("ZSCORE peek", "inReal");
         ZscoreStream sp = this;
         double x;
         double numer;
         double tempReal;
         double meanValue1;
         double variance;
         int barsSinceReseed = sp.barsSinceReseed;
         double cur_outReal;
         int j;
         double peakTotal2 = sp.peakTotal2;
         double periodTotal1 = sp.periodTotal1;
         double periodTotal2 = sp.periodTotal2;
         double shift = sp.shift;
         int trailingIdx = sp.trailingIdx;
         int windowStart;
         int pkSlot0;
         double pkVal0;
         pkSlot0 = sp.i & sp.xMask;
         pkVal0 = inReal;
         /* Add the incoming value, measured against the shift. */
         x = ((sp.i & sp.xMask) != pkSlot0) ? sp.x_inReal[sp.i & sp.xMask] : pkVal0;
         tempReal = x - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanValue1 = periodTotal1 * sp.invPeriod;
         variance = periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
         /* Form the numerator from the shifted value, as the sums are: x minus
          * a rounded mean loses the digits a low-spread series has, and dividing
          * by a small deviation turns that loss into the result's relative error.
          */
         numer = x - shift - meanValue1;
         /* Remove the trailing value (prepares the next window). */
         tempReal = (((trailingIdx & sp.xMask) != pkSlot0) ? sp.x_inReal[trailingIdx & sp.xMask] : pkVal0) - shift;
         periodTotal1 -= tempReal;
         tempReal *= tempReal;
         periodTotal2 -= tempReal;
         trailingIdx += 1;
         /* Rebuild with a fresh two-pass when the variance has shrunk below 1e-6
          * of the LARGEST mean squared deviation held since the last rebuild, or at
          * least every 32 windows. Measure against that peak, not the current sum:
          * the rounding the running sums carry scales with the peak, so once a
          * series settles back near the shift, or an outlier leaves the window,
          * the current sum holds nothing but that rounding. The collapse is seen
          * on the first bar whose sums carry it, and the rebuild recomputes that
          * bar.
          */
         barsSinceReseed -= 1;
         if( variance < 0.000001 * (peakTotal2 * sp.invPeriod) || barsSinceReseed <= 0 ) {
            windowStart = sp.i - sp.nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= sp.i; j += 1 ) {
               tempReal += ((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
            }
            shift = tempReal * sp.invPeriod;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= sp.i; j += 1 ) {
               tempReal = (((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0) - shift;
               periodTotal1 += tempReal;
               tempReal *= tempReal;
               periodTotal2 += tempReal;
            }
            meanValue1 = periodTotal1 * sp.invPeriod;
            variance = periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
            /* A window flat to within the rounding of its own mean leaves the
             * variance at that rounding, which would fire the trigger again on
             * every bar. Anchored on one of its own values it cannot: the variance
             * is then at least 1/(2n) of the mean square it is extracted from.
             */
            if( variance < 0.000001 * (periodTotal2 * sp.invPeriod) ) {
               shift = ((sp.i & sp.xMask) != pkSlot0) ? sp.x_inReal[sp.i & sp.xMask] : pkVal0;
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= sp.i; j += 1 ) {
                  tempReal = (((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0) - shift;
                  periodTotal1 += tempReal;
                  tempReal *= tempReal;
                  periodTotal2 += tempReal;
               }
               meanValue1 = periodTotal1 * sp.invPeriod;
               variance = periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
            }
            /* Before the re-remove below: the peak must hold the whole window. */
            /* After the re-anchor a window with any spread sits orders above this
             * floor, so it catches only a variance that rounding left at or below
             * 0. That keeps the variance non-negative, so the square root below
             * needs no guard (#243). A negative variance always gets here: the
             * peak is never negative, so the trigger fires on it.
             */
            if( variance < 0.000000000001 * (periodTotal2 * sp.invPeriod) ) {
               variance = 0.0;
            }
            numer = x - shift - meanValue1;
            /* Re-remove the trailing value under the new shift so the carried state
             * matches the non-reseed path.
             */
            tempReal = (((windowStart & sp.xMask) != pkSlot0) ? sp.x_inReal[windowStart & sp.xMask] : pkVal0) - shift;
            periodTotal1 -= tempReal;
            tempReal *= tempReal;
            periodTotal2 -= tempReal;
         }
         /* Test the computed variance exactly, never against an epsilon band: an
          * absolute band zeroes the windows of a low-priced or low-spread series
          * that fall below it.
          */
         cur_outReal = (variance == 0.0) ? 0.0 : numer / Math.sqrt(variance);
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
      public ZscoreStream clone() {
         return new ZscoreStream(this);
      }
   }
   private void zscoreStepImpl( ZscoreStream sp, double inReal )
   {
      double x;
      double numer;
      double tempReal;
      double meanValue1;
      double variance;
      sp.x_inReal[sp.i & sp.xMask] = inReal;
      /* Add the incoming value, measured against the shift. */
      x = sp.x_inReal[sp.i & sp.xMask];
      tempReal = x - sp.shift;
      sp.periodTotal1 += tempReal;
      tempReal *= tempReal;
      sp.periodTotal2 += tempReal;
      sp.peakTotal2 = (sp.periodTotal2 > sp.peakTotal2) ? sp.periodTotal2 : sp.peakTotal2;
      meanValue1 = sp.periodTotal1 * sp.invPeriod;
      variance = sp.periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
      /* Form the numerator from the shifted value, as the sums are: x minus
       * a rounded mean loses the digits a low-spread series has, and dividing
       * by a small deviation turns that loss into the result's relative error.
       */
      numer = x - sp.shift - meanValue1;
      /* Remove the trailing value (prepares the next window). */
      tempReal = sp.x_inReal[sp.trailingIdx & sp.xMask] - sp.shift;
      sp.periodTotal1 -= tempReal;
      tempReal *= tempReal;
      sp.periodTotal2 -= tempReal;
      sp.trailingIdx += 1;
      /* Rebuild with a fresh two-pass when the variance has shrunk below 1e-6
       * of the LARGEST mean squared deviation held since the last rebuild, or at
       * least every 32 windows. Measure against that peak, not the current sum:
       * the rounding the running sums carry scales with the peak, so once a
       * series settles back near the shift, or an outlier leaves the window,
       * the current sum holds nothing but that rounding. The collapse is seen
       * on the first bar whose sums carry it, and the rebuild recomputes that
       * bar.
       */
      sp.barsSinceReseed -= 1;
      if( variance < 0.000001 * (sp.peakTotal2 * sp.invPeriod) || sp.barsSinceReseed <= 0 ) {
         sp.barsSinceReseed = 32 * sp.optInTimePeriod;
         sp.windowStart = sp.i - sp.nbInitialElementNeeded;
         tempReal = 0.0;
         for( sp.j = sp.windowStart; sp.j <= sp.i; sp.j += 1 ) {
            tempReal += sp.x_inReal[sp.j & sp.xMask];
         }
         sp.shift = tempReal * sp.invPeriod;
         sp.periodTotal1 = 0.0;
         sp.periodTotal2 = 0.0;
         for( sp.j = sp.windowStart; sp.j <= sp.i; sp.j += 1 ) {
            tempReal = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
            sp.periodTotal1 += tempReal;
            tempReal *= tempReal;
            sp.periodTotal2 += tempReal;
         }
         meanValue1 = sp.periodTotal1 * sp.invPeriod;
         variance = sp.periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
         /* A window flat to within the rounding of its own mean leaves the
          * variance at that rounding, which would fire the trigger again on
          * every bar. Anchored on one of its own values it cannot: the variance
          * is then at least 1/(2n) of the mean square it is extracted from.
          */
         if( variance < 0.000001 * (sp.periodTotal2 * sp.invPeriod) ) {
            sp.shift = sp.x_inReal[sp.i & sp.xMask];
            sp.periodTotal1 = 0.0;
            sp.periodTotal2 = 0.0;
            for( sp.j = sp.windowStart; sp.j <= sp.i; sp.j += 1 ) {
               tempReal = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
               sp.periodTotal1 += tempReal;
               tempReal *= tempReal;
               sp.periodTotal2 += tempReal;
            }
            meanValue1 = sp.periodTotal1 * sp.invPeriod;
            variance = sp.periodTotal2 * sp.invPeriod - meanValue1 * meanValue1;
         }
         /* Before the re-remove below: the peak must hold the whole window. */
         sp.peakTotal2 = sp.periodTotal2;
         /* After the re-anchor a window with any spread sits orders above this
          * floor, so it catches only a variance that rounding left at or below
          * 0. That keeps the variance non-negative, so the square root below
          * needs no guard (#243). A negative variance always gets here: the
          * peak is never negative, so the trigger fires on it.
          */
         if( variance < 0.000000000001 * (sp.periodTotal2 * sp.invPeriod) ) {
            variance = 0.0;
         }
         numer = x - sp.shift - meanValue1;
         /* Re-remove the trailing value under the new shift so the carried state
          * matches the non-reseed path.
          */
         tempReal = sp.x_inReal[sp.windowStart & sp.xMask] - sp.shift;
         sp.periodTotal1 -= tempReal;
         tempReal *= tempReal;
         sp.periodTotal2 -= tempReal;
      }
      /* Test the computed variance exactly, never against an epsilon band: an
       * absolute band zeroes the windows of a low-priced or low-spread series
       * that fall below it.
       */
      sp.cur_outReal = (variance == 0.0) ? 0.0 : numer / Math.sqrt(variance);
      sp.i += 1;
   }
   private RetCode zscoreOpenImpl( ZscoreStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double x = 0;
      double numer = 0;
      double tempReal = 0;
      double shift;
      double periodTotal1;
      double periodTotal2;
      double meanValue1 = 0;
      double variance = 0;
      double invPeriod;
      double peakTotal2;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart = 0;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* Identify the minimum number of price bar needed to calculate
       * at least one output.
       */
      nbInitialElementNeeded = optInTimePeriod - 1;
      /* Move up the start index if there is not enough initial data. */
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      invPeriod = 1.0 / (double)optInTimePeriod;
      /* Measure deviations against a shift near the window: the running sums
       * periodTotal1 = sum(inReal-shift) and periodTotal2 = sum((inReal-shift)^2)
       * stay at variance scale, so variance = periodTotal2/period - mean^2 no longer
       * subtracts two ~mean^2 quantities. Anchor the shift to the first window value.
       */
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = inReal[trailingIdx];
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         tempReal = inReal[j] - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
      }
      /* inReal and outReal may be the same buffer: each trailing value is consumed
       * before its slot is overwritten by the output.
       */
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      do {
         /* Add the incoming value, measured against the shift. */
         x = inReal[i];
         tempReal = x - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanValue1 = periodTotal1 * invPeriod;
         variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
         /* Form the numerator from the shifted value, as the sums are: x minus
          * a rounded mean loses the digits a low-spread series has, and dividing
          * by a small deviation turns that loss into the result's relative error.
          */
         numer = x - shift - meanValue1;
         /* Remove the trailing value (prepares the next window). */
         tempReal = inReal[trailingIdx] - shift;
         periodTotal1 -= tempReal;
         tempReal *= tempReal;
         periodTotal2 -= tempReal;
         trailingIdx += 1;
         /* Rebuild with a fresh two-pass when the variance has shrunk below 1e-6
          * of the LARGEST mean squared deviation held since the last rebuild, or at
          * least every 32 windows. Measure against that peak, not the current sum:
          * the rounding the running sums carry scales with the peak, so once a
          * series settles back near the shift, or an outlier leaves the window,
          * the current sum holds nothing but that rounding. The collapse is seen
          * on the first bar whose sums carry it, and the rebuild recomputes that
          * bar.
          */
         barsSinceReseed -= 1;
         if( variance < 0.000001 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += inReal[j];
            }
            shift = tempReal * invPeriod;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal = inReal[j] - shift;
               periodTotal1 += tempReal;
               tempReal *= tempReal;
               periodTotal2 += tempReal;
            }
            meanValue1 = periodTotal1 * invPeriod;
            variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            /* A window flat to within the rounding of its own mean leaves the
             * variance at that rounding, which would fire the trigger again on
             * every bar. Anchored on one of its own values it cannot: the variance
             * is then at least 1/(2n) of the mean square it is extracted from.
             */
            if( variance < 0.000001 * (periodTotal2 * invPeriod) ) {
               shift = inReal[i];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  tempReal = inReal[j] - shift;
                  periodTotal1 += tempReal;
                  tempReal *= tempReal;
                  periodTotal2 += tempReal;
               }
               meanValue1 = periodTotal1 * invPeriod;
               variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            }
            /* Before the re-remove below: the peak must hold the whole window. */
            peakTotal2 = periodTotal2;
            /* After the re-anchor a window with any spread sits orders above this
             * floor, so it catches only a variance that rounding left at or below
             * 0. That keeps the variance non-negative, so the square root below
             * needs no guard (#243). A negative variance always gets here: the
             * peak is never negative, so the trigger fires on it.
             */
            if( variance < 0.000000000001 * (periodTotal2 * invPeriod) ) {
               variance = 0.0;
            }
            numer = x - shift - meanValue1;
            /* Re-remove the trailing value under the new shift so the carried state
             * matches the non-reseed path.
             */
            tempReal = inReal[windowStart] - shift;
            periodTotal1 -= tempReal;
            tempReal *= tempReal;
            periodTotal2 -= tempReal;
         }
         /* Test the computed variance exactly, never against an epsilon band: an
          * absolute band zeroes the windows of a low-priced or low-spread series
          * that fall below it.
          */
         outReal[outIdx++ * outStride] = (variance == 0.0) ? 0.0 : numer / Math.sqrt(variance);
         i += 1;
      } while( i <= endIdx );
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capX = i - trailingIdx + 1;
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
      sp.optInTimePeriod = optInTimePeriod;
      sp.shift = shift;
      sp.periodTotal1 = periodTotal1;
      sp.periodTotal2 = periodTotal2;
      sp.invPeriod = invPeriod;
      sp.peakTotal2 = peakTotal2;
      sp.trailingIdx = trailingIdx;
      sp.nbInitialElementNeeded = nbInitialElementNeeded;
      sp.barsSinceReseed = barsSinceReseed;
      sp.j = j;
      sp.windowStart = windowStart;
      sp.i = i;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   private RetCode zscoreOpenSinkFrame( ZscoreStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      double x;
      double numer;
      double tempReal;
      double shift;
      double periodTotal1;
      double periodTotal2;
      double meanValue1;
      double variance;
      double invPeriod;
      double peakTotal2;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart = 0;
      int nbInitialElementNeeded;
      int barsSinceReseed;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* Identify the minimum number of price bar needed to calculate
       * at least one output.
       */
      nbInitialElementNeeded = optInTimePeriod - 1;
      /* Move up the start index if there is not enough initial data. */
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      invPeriod = 1.0 / (double)optInTimePeriod;
      /* Measure deviations against a shift near the window: the running sums
       * periodTotal1 = sum(inReal-shift) and periodTotal2 = sum((inReal-shift)^2)
       * stay at variance scale, so variance = periodTotal2/period - mean^2 no longer
       * subtracts two ~mean^2 quantities. Anchor the shift to the first window value.
       */
      trailingIdx = startIdx - nbInitialElementNeeded;
      shift = inReal[trailingIdx];
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx; j < startIdx; j += 1 ) {
         tempReal = inReal[j] - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
      }
      /* inReal and outReal may be the same buffer: each trailing value is consumed
       * before its slot is overwritten by the output.
       */
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      while( i < endIdx ) {
         /* Add the incoming value, measured against the shift. */
         x = inReal[i];
         tempReal = x - shift;
         periodTotal1 += tempReal;
         tempReal *= tempReal;
         periodTotal2 += tempReal;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanValue1 = periodTotal1 * invPeriod;
         variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
         /* Form the numerator from the shifted value, as the sums are: x minus
          * a rounded mean loses the digits a low-spread series has, and dividing
          * by a small deviation turns that loss into the result's relative error.
          */
         numer = x - shift - meanValue1;
         /* Remove the trailing value (prepares the next window). */
         tempReal = inReal[trailingIdx] - shift;
         periodTotal1 -= tempReal;
         tempReal *= tempReal;
         periodTotal2 -= tempReal;
         trailingIdx += 1;
         /* Rebuild with a fresh two-pass when the variance has shrunk below 1e-6
          * of the LARGEST mean squared deviation held since the last rebuild, or at
          * least every 32 windows. Measure against that peak, not the current sum:
          * the rounding the running sums carry scales with the peak, so once a
          * series settles back near the shift, or an outlier leaves the window,
          * the current sum holds nothing but that rounding. The collapse is seen
          * on the first bar whose sums carry it, and the rebuild recomputes that
          * bar.
          */
         barsSinceReseed -= 1;
         if( variance < 0.000001 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - nbInitialElementNeeded;
            tempReal = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal += inReal[j];
            }
            shift = tempReal * invPeriod;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal = inReal[j] - shift;
               periodTotal1 += tempReal;
               tempReal *= tempReal;
               periodTotal2 += tempReal;
            }
            meanValue1 = periodTotal1 * invPeriod;
            variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            /* A window flat to within the rounding of its own mean leaves the
             * variance at that rounding, which would fire the trigger again on
             * every bar. Anchored on one of its own values it cannot: the variance
             * is then at least 1/(2n) of the mean square it is extracted from.
             */
            if( variance < 0.000001 * (periodTotal2 * invPeriod) ) {
               shift = inReal[i];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  tempReal = inReal[j] - shift;
                  periodTotal1 += tempReal;
                  tempReal *= tempReal;
                  periodTotal2 += tempReal;
               }
               meanValue1 = periodTotal1 * invPeriod;
               variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
            }
            /* Before the re-remove below: the peak must hold the whole window. */
            peakTotal2 = periodTotal2;
            /* After the re-anchor a window with any spread sits orders above this
             * floor, so it catches only a variance that rounding left at or below
             * 0. That keeps the variance non-negative, so the square root below
             * needs no guard (#243). A negative variance always gets here: the
             * peak is never negative, so the trigger fires on it.
             */
            if( variance < 0.000000000001 * (periodTotal2 * invPeriod) ) {
               variance = 0.0;
            }
            numer = x - shift - meanValue1;
            /* Re-remove the trailing value under the new shift so the carried state
             * matches the non-reseed path.
             */
            tempReal = inReal[windowStart] - shift;
            periodTotal1 -= tempReal;
            tempReal *= tempReal;
            periodTotal2 -= tempReal;
         }
         outIdx += 1;
         i += 1;
      }
      /* Add the incoming value, measured against the shift. */
      x = inReal[i];
      tempReal = x - shift;
      periodTotal1 += tempReal;
      tempReal *= tempReal;
      periodTotal2 += tempReal;
      peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
      meanValue1 = periodTotal1 * invPeriod;
      variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
      /* Form the numerator from the shifted value, as the sums are: x minus
       * a rounded mean loses the digits a low-spread series has, and dividing
       * by a small deviation turns that loss into the result's relative error.
       */
      numer = x - shift - meanValue1;
      /* Remove the trailing value (prepares the next window). */
      tempReal = inReal[trailingIdx] - shift;
      periodTotal1 -= tempReal;
      tempReal *= tempReal;
      periodTotal2 -= tempReal;
      trailingIdx += 1;
      /* Rebuild with a fresh two-pass when the variance has shrunk below 1e-6
       * of the LARGEST mean squared deviation held since the last rebuild, or at
       * least every 32 windows. Measure against that peak, not the current sum:
       * the rounding the running sums carry scales with the peak, so once a
       * series settles back near the shift, or an outlier leaves the window,
       * the current sum holds nothing but that rounding. The collapse is seen
       * on the first bar whose sums carry it, and the rebuild recomputes that
       * bar.
       */
      barsSinceReseed -= 1;
      if( variance < 0.000001 * (peakTotal2 * invPeriod) || barsSinceReseed <= 0 ) {
         barsSinceReseed = 32 * optInTimePeriod;
         windowStart = i - nbInitialElementNeeded;
         tempReal = 0.0;
         for( j = windowStart; j <= i; j += 1 ) {
            tempReal += inReal[j];
         }
         shift = tempReal * invPeriod;
         periodTotal1 = 0.0;
         periodTotal2 = 0.0;
         for( j = windowStart; j <= i; j += 1 ) {
            tempReal = inReal[j] - shift;
            periodTotal1 += tempReal;
            tempReal *= tempReal;
            periodTotal2 += tempReal;
         }
         meanValue1 = periodTotal1 * invPeriod;
         variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
         /* A window flat to within the rounding of its own mean leaves the
          * variance at that rounding, which would fire the trigger again on
          * every bar. Anchored on one of its own values it cannot: the variance
          * is then at least 1/(2n) of the mean square it is extracted from.
          */
         if( variance < 0.000001 * (periodTotal2 * invPeriod) ) {
            shift = inReal[i];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               tempReal = inReal[j] - shift;
               periodTotal1 += tempReal;
               tempReal *= tempReal;
               periodTotal2 += tempReal;
            }
            meanValue1 = periodTotal1 * invPeriod;
            variance = periodTotal2 * invPeriod - meanValue1 * meanValue1;
         }
         /* Before the re-remove below: the peak must hold the whole window. */
         peakTotal2 = periodTotal2;
         /* After the re-anchor a window with any spread sits orders above this
          * floor, so it catches only a variance that rounding left at or below
          * 0. That keeps the variance non-negative, so the square root below
          * needs no guard (#243). A negative variance always gets here: the
          * peak is never negative, so the trigger fires on it.
          */
         if( variance < 0.000000000001 * (periodTotal2 * invPeriod) ) {
            variance = 0.0;
         }
         numer = x - shift - meanValue1;
         /* Re-remove the trailing value under the new shift so the carried state
          * matches the non-reseed path.
          */
         tempReal = inReal[windowStart] - shift;
         periodTotal1 -= tempReal;
         tempReal *= tempReal;
         periodTotal2 -= tempReal;
      }
      /* Test the computed variance exactly, never against an epsilon band: an
       * absolute band zeroes the windows of a low-priced or low-spread series
       * that fall below it.
       */
      outReal[0] = (variance == 0.0) ? 0.0 : numer / Math.sqrt(variance);
      outIdx += 1;
      i += 1;
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capX = i - trailingIdx + 1;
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
      sp.optInTimePeriod = optInTimePeriod;
      sp.shift = shift;
      sp.periodTotal1 = periodTotal1;
      sp.periodTotal2 = periodTotal2;
      sp.invPeriod = invPeriod;
      sp.peakTotal2 = peakTotal2;
      sp.trailingIdx = trailingIdx;
      sp.nbInitialElementNeeded = nbInitialElementNeeded;
      sp.barsSinceReseed = barsSinceReseed;
      sp.j = j;
      sp.windowStart = windowStart;
      sp.i = i;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[0];
      return RetCode.SUCCESS;
   }
   /* zscoreOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   ZscoreStream zscoreOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      ZscoreStream sp = new ZscoreStream(this);
      RetCode retCode = zscoreOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ZSCORE openAndFill", inReal.length, startIdx, zscoreLookback(optInTimePeriod));
      }
      throw streamFailure("ZSCORE openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind zscoreOpen (composition seam). */
   ZscoreStream zscoreOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      ZscoreStream sp = new ZscoreStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = zscoreOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ZSCORE open", inReal.length, startIdx, zscoreLookback(optInTimePeriod));
      }
      throw streamFailure("ZSCORE open", retCode);
   }
   /**
    * Open a live ZSCORE stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#zscore} at that bar.
    * <p>The history must hold at least {@code zscoreLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public ZscoreStream zscoreOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("ZSCORE open", "inReal", inReal);
      requireHistory("ZSCORE open", inReal.length);
      return zscoreOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#zscoreOpen} that also fills the output array(s) bit-identically
    * to {@link Core#zscore} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link ZscoreStream#outRange()}.
    */
   public ZscoreStream zscoreOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("ZSCORE openAndFill", "inReal", inReal);
      requireHistory("ZSCORE openAndFill", inReal.length);
      int guardOutLen = openFillCount("ZSCORE openAndFill", inReal.length, zscoreLookback(optInTimePeriod));
      requireLength("ZSCORE openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("ZSCORE openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return zscoreOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
