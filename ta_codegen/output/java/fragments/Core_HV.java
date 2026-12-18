/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 KM     Initial version (#687).
 */

   /**
    * Number of leading input bars {@link Core#hv} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of returns in the window (default 20; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInAnnualization Periods per year; 1 leaves the per-bar figure
    *        (default 252; minimum 0; {@link Core#REAL_DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int hvLookback( int optInTimePeriod, double optInAnnualization )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      if( optInAnnualization == REAL_DEFAULT ) {
         optInAnnualization = 2.52e2;
      } else if( !(optInAnnualization >= 0e0 && optInAnnualization <= REAL_MAX) ) {
         return -1;
      }
      return optInTimePeriod ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#hv}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of returns in the window (default 20; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInAnnualization Periods per year; 1 leaves the per-bar figure
    *        (default 252; minimum 0; {@link Core#REAL_DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int hvDisplayShift( int optInTimePeriod, double optInAnnualization, int outputIdx )
   {
      if( hvLookback( optInTimePeriod, optInAnnualization ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode hvImpl( int startIdx,
                   int endIdx,
                   double inReal[],
                   int optInTimePeriod,
                   double optInAnnualization,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double shift;
      double periodTotal1;
      double periodTotal2;
      double peakTotal2;
      double price;
      double prevPrice;
      double trailingPrevPrice;
      double windowPrevPrice;
      double ret;
      double dev;
      double dPeriod;
      double invPeriod;
      double meanDev;
      double moment2;
      double sqrtAnnual;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart;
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
      if( optInAnnualization == REAL_DEFAULT ) {
         optInAnnualization = 2.52e2;
      } else if( !(optInAnnualization >= 0e0 && optInAnnualization <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx < optInTimePeriod ) {
         startIdx = optInTimePeriod;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      dPeriod = (double)optInTimePeriod;
      invPeriod = 1.0 / dPeriod;
      sqrtAnnual = Math.sqrt(optInAnnualization);
      trailingIdx = startIdx - optInTimePeriod;
      prevPrice = inReal[trailingIdx];
      price = inReal[trailingIdx + 1];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 ) {
         ret = Math.log(price / prevPrice);
      }
      shift = ret;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx + 1; j < startIdx; j += 1 ) {
         price = inReal[j];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      do {
         price = inReal[i];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;
         trailingPrevPrice = inReal[trailingIdx];
         trailingIdx += 1;
         price = inReal[trailingIdx];
         ret = 0.0;
         if( price > 0.0 && trailingPrevPrice > 0.0 ) {
            ret = Math.log(price / trailingPrevPrice);
         }
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - optInTimePeriod + 1;
            windowPrevPrice = inReal[windowStart - 1];
            dev = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev += ret;
            }
            shift = dev * invPeriod;
            windowPrevPrice = inReal[windowStart - 1];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
            if( moment2 < 0.000001 * periodTotal2 ) {
               shift = ret;
               windowPrevPrice = inReal[windowStart - 1];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  price = inReal[j];
                  ret = 0.0;
                  if( price > 0.0 && windowPrevPrice > 0.0 ) {
                     ret = Math.log(price / windowPrevPrice);
                  }
                  windowPrevPrice = price;
                  dev = ret - shift;
                  periodTotal1 += dev;
                  periodTotal2 += dev * dev;
               }
               meanDev = periodTotal1 * invPeriod;
               moment2 = periodTotal2 - meanDev * periodTotal1;
            }
            peakTotal2 = periodTotal2;
            price = inReal[windowStart];
            ret = 0.0;
            if( price > 0.0 && inReal[windowStart - 1] > 0.0 ) {
               ret = Math.log(price / inReal[windowStart - 1]);
            }
            dev = ret - shift;
            periodTotal1 -= dev;
            periodTotal2 -= dev * dev;
         }
         outReal[outIdx++] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode hvImpl( int startIdx,
                   int endIdx,
                   float inReal[],
                   int optInTimePeriod,
                   double optInAnnualization,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double shift;
      double periodTotal1;
      double periodTotal2;
      double peakTotal2;
      double price;
      double prevPrice;
      double trailingPrevPrice;
      double windowPrevPrice;
      double ret;
      double dev;
      double dPeriod;
      double invPeriod;
      double meanDev;
      double moment2;
      double sqrtAnnual;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart;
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
      if( optInAnnualization == REAL_DEFAULT ) {
         optInAnnualization = 2.52e2;
      } else if( !(optInAnnualization >= 0e0 && optInAnnualization <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx < optInTimePeriod ) {
         startIdx = optInTimePeriod;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      dPeriod = (double)optInTimePeriod;
      invPeriod = 1.0 / dPeriod;
      sqrtAnnual = Math.sqrt(optInAnnualization);
      trailingIdx = startIdx - optInTimePeriod;
      prevPrice = (double)inReal[trailingIdx];
      price = (double)inReal[trailingIdx + 1];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 ) {
         ret = Math.log(price / prevPrice);
      }
      shift = ret;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx + 1; j < startIdx; j += 1 ) {
         price = (double)inReal[j];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      do {
         price = (double)inReal[i];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;
         trailingPrevPrice = (double)inReal[trailingIdx];
         trailingIdx += 1;
         price = (double)inReal[trailingIdx];
         ret = 0.0;
         if( price > 0.0 && trailingPrevPrice > 0.0 ) {
            ret = Math.log(price / trailingPrevPrice);
         }
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - optInTimePeriod + 1;
            windowPrevPrice = (double)inReal[windowStart - 1];
            dev = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = (double)inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev += ret;
            }
            shift = dev * invPeriod;
            windowPrevPrice = (double)inReal[windowStart - 1];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = (double)inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
            if( moment2 < 0.000001 * periodTotal2 ) {
               shift = ret;
               windowPrevPrice = (double)inReal[windowStart - 1];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  price = (double)inReal[j];
                  ret = 0.0;
                  if( price > 0.0 && windowPrevPrice > 0.0 ) {
                     ret = Math.log(price / windowPrevPrice);
                  }
                  windowPrevPrice = price;
                  dev = ret - shift;
                  periodTotal1 += dev;
                  periodTotal2 += dev * dev;
               }
               meanDev = periodTotal1 * invPeriod;
               moment2 = periodTotal2 - meanDev * periodTotal1;
            }
            peakTotal2 = periodTotal2;
            price = (double)inReal[windowStart];
            ret = 0.0;
            if( price > 0.0 && (double)inReal[windowStart - 1] > 0.0 ) {
               ret = Math.log(price / (double)inReal[windowStart - 1]);
            }
            dev = ret - shift;
            periodTotal1 -= dev;
            periodTotal2 -= dev * dev;
         }
         outReal[outIdx++] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Historical Volatility: the annualised sample standard deviation of guarded
    * one-bar log returns over a trailing window.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/hv">ta-lib.org/functions/hv</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The result is a fraction; multiply by 100 for a percentage.</li>
    * <li>The divisor is the sample one ({@code n-1}); the population figure is this value multiplied by {@code sqrt((n-1)/n)}.</li>
    * <li>A return touching a price that is not above 0 counts as 0 and the bar still counts in the window.</li>
    * <li>Same value as STDDEV(LN(ROCR(x, 1)), n) scaled by sqrt(A·n/(n-1)) on positive prices, to rounding: the running sums are kept on the returns' own deviations and rebuilt on their own schedule, so the last digits differ.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#hvLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price series.
    * @param optInTimePeriod Number of returns in the window (default 20; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInAnnualization Periods per year; 1 leaves the per-bar figure
    *        (default 252; minimum 0; {@link Core#REAL_DEFAULT} selects the default).
    * @param outReal Annualised historical volatility as a fraction. Must hold
    *        at least {@code endIdx - max(startIdx, hvLookback(...)) + 1} values, and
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
    * @see Core#rogerssatchell
    * @see Core#stddev
    * @see Core#sharpe
    */
   public OutRange hv( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       double optInAnnualization,
                       double outReal[] )
   {
      requireIndexRange("HV", startIdx, endIdx);
      int guardStart = clampedStart("HV", startIdx, hvLookback(optInTimePeriod, optInAnnualization));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("HV", "inReal", inReal, guardInLen);
      requireLength("HV", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = hvImpl(startIdx, endIdx, inReal, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("HV", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Historical Volatility: the annualised sample standard deviation of guarded
    * one-bar log returns over a trailing window.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/hv">ta-lib.org/functions/hv</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The result is a fraction; multiply by 100 for a percentage.</li>
    * <li>The divisor is the sample one ({@code n-1}); the population figure is this value multiplied by {@code sqrt((n-1)/n)}.</li>
    * <li>A return touching a price that is not above 0 counts as 0 and the bar still counts in the window.</li>
    * <li>Same value as STDDEV(LN(ROCR(x, 1)), n) scaled by sqrt(A·n/(n-1)) on positive prices, to rounding: the running sums are kept on the returns' own deviations and rebuilt on their own schedule, so the last digits differ.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#hvLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price series.
    * @param optInTimePeriod Number of returns in the window (default 20; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInAnnualization Periods per year; 1 leaves the per-bar figure
    *        (default 252; minimum 0; {@link Core#REAL_DEFAULT} selects the default).
    * @param outReal Annualised historical volatility as a fraction. Must hold
    *        at least {@code endIdx - max(startIdx, hvLookback(...)) + 1} values, and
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
    * @see Core#rogerssatchell
    * @see Core#stddev
    * @see Core#sharpe
    */
   public OutRange hv( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       double optInAnnualization,
                       double outReal[] )
   {
      requireIndexRange("HV", startIdx, endIdx);
      int guardStart = clampedStart("HV", startIdx, hvLookback(optInTimePeriod, optInAnnualization));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("HV", "inReal", inReal, guardInLen);
      requireLength("HV", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = hvImpl(startIdx, endIdx, inReal, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("HV", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live HV stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#hv} over the same series.
    * Open with {@link Core#hvOpen}; there is no close — the handle is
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
   public static final class HvStream {
      private Core core;
      private int optInTimePeriod;
      private double optInAnnualization;
      private double shift;
      private double periodTotal1;
      private double periodTotal2;
      private double peakTotal2;
      private double prevPrice;
      private double dPeriod;
      private double invPeriod;
      private double sqrtAnnual;
      private int trailingIdx;
      private int barsSinceReseed;
      private int j;
      private int windowStart;
      private int i;
      private int xMask;
      private double[] x_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private HvStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#hv} reports over the same bars: the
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
            throw failure("HV advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private HvStream( HvStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInAnnualization = other.optInAnnualization;
         this.shift = other.shift;
         this.periodTotal1 = other.periodTotal1;
         this.periodTotal2 = other.periodTotal2;
         this.peakTotal2 = other.peakTotal2;
         this.prevPrice = other.prevPrice;
         this.dPeriod = other.dPeriod;
         this.invPeriod = other.invPeriod;
         this.sqrtAnnual = other.sqrtAnnual;
         this.trailingIdx = other.trailingIdx;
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
            throw failure("HV update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("HV update", "inReal");
         core.hvStepImpl(this, inReal);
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
            throw nonFiniteBar("HV peek", "inReal");
         HvStream sp = this;
         double price;
         double trailingPrevPrice;
         double windowPrevPrice;
         double ret;
         double dev;
         double meanDev;
         double moment2;
         int barsSinceReseed = sp.barsSinceReseed;
         double cur_outReal;
         int j;
         double peakTotal2 = sp.peakTotal2;
         double periodTotal1 = sp.periodTotal1;
         double periodTotal2 = sp.periodTotal2;
         double prevPrice = sp.prevPrice;
         double shift = sp.shift;
         int trailingIdx = sp.trailingIdx;
         int windowStart;
         int pkSlot0;
         double pkVal0;
         pkSlot0 = sp.i & sp.xMask;
         pkVal0 = inReal;
         price = ((sp.i & sp.xMask) != pkSlot0) ? sp.x_inReal[sp.i & sp.xMask] : pkVal0;
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanDev = periodTotal1 * sp.invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;
         trailingPrevPrice = ((trailingIdx & sp.xMask) != pkSlot0) ? sp.x_inReal[trailingIdx & sp.xMask] : pkVal0;
         trailingIdx += 1;
         price = ((trailingIdx & sp.xMask) != pkSlot0) ? sp.x_inReal[trailingIdx & sp.xMask] : pkVal0;
         ret = 0.0;
         if( price > 0.0 && trailingPrevPrice > 0.0 ) {
            ret = Math.log(price / trailingPrevPrice);
         }
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0 ) {
            windowStart = sp.i - sp.optInTimePeriod + 1;
            windowPrevPrice = (((windowStart - 1) & sp.xMask) != pkSlot0) ? sp.x_inReal[(windowStart - 1) & sp.xMask] : pkVal0;
            dev = 0.0;
            for( j = windowStart; j <= sp.i; j += 1 ) {
               price = ((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev += ret;
            }
            shift = dev * sp.invPeriod;
            windowPrevPrice = (((windowStart - 1) & sp.xMask) != pkSlot0) ? sp.x_inReal[(windowStart - 1) & sp.xMask] : pkVal0;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= sp.i; j += 1 ) {
               price = ((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * sp.invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
            if( moment2 < 0.000001 * periodTotal2 ) {
               shift = ret;
               windowPrevPrice = (((windowStart - 1) & sp.xMask) != pkSlot0) ? sp.x_inReal[(windowStart - 1) & sp.xMask] : pkVal0;
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= sp.i; j += 1 ) {
                  price = ((j & sp.xMask) != pkSlot0) ? sp.x_inReal[j & sp.xMask] : pkVal0;
                  ret = 0.0;
                  if( price > 0.0 && windowPrevPrice > 0.0 ) {
                     ret = Math.log(price / windowPrevPrice);
                  }
                  windowPrevPrice = price;
                  dev = ret - shift;
                  periodTotal1 += dev;
                  periodTotal2 += dev * dev;
               }
               meanDev = periodTotal1 * sp.invPeriod;
               moment2 = periodTotal2 - meanDev * periodTotal1;
            }
            price = ((windowStart & sp.xMask) != pkSlot0) ? sp.x_inReal[windowStart & sp.xMask] : pkVal0;
            ret = 0.0;
            if( price > 0.0 && ((((windowStart - 1) & sp.xMask) != pkSlot0) ? sp.x_inReal[(windowStart - 1) & sp.xMask] : pkVal0) > 0.0 ) {
               ret = Math.log(price / ((((windowStart - 1) & sp.xMask) != pkSlot0) ? sp.x_inReal[(windowStart - 1) & sp.xMask] : pkVal0));
            }
            dev = ret - shift;
            periodTotal1 -= dev;
            periodTotal2 -= dev * dev;
         }
         cur_outReal = (moment2 > 0.0) ? sp.sqrtAnnual * Math.sqrt(moment2 / (sp.dPeriod - 1.0)) : 0.0;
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
      public HvStream clone() {
         return new HvStream(this);
      }
   }
   private void hvStepImpl( HvStream sp, double inReal )
   {
      double price;
      double trailingPrevPrice;
      double windowPrevPrice;
      double ret;
      double dev;
      double meanDev;
      double moment2;
      sp.x_inReal[sp.i & sp.xMask] = inReal;
      price = sp.x_inReal[sp.i & sp.xMask];
      ret = 0.0;
      if( price > 0.0 && sp.prevPrice > 0.0 ) {
         ret = Math.log(price / sp.prevPrice);
      }
      sp.prevPrice = price;
      dev = ret - sp.shift;
      sp.periodTotal1 += dev;
      sp.periodTotal2 += dev * dev;
      sp.peakTotal2 = (sp.periodTotal2 > sp.peakTotal2) ? sp.periodTotal2 : sp.peakTotal2;
      meanDev = sp.periodTotal1 * sp.invPeriod;
      moment2 = sp.periodTotal2 - meanDev * sp.periodTotal1;
      trailingPrevPrice = sp.x_inReal[sp.trailingIdx & sp.xMask];
      sp.trailingIdx += 1;
      price = sp.x_inReal[sp.trailingIdx & sp.xMask];
      ret = 0.0;
      if( price > 0.0 && trailingPrevPrice > 0.0 ) {
         ret = Math.log(price / trailingPrevPrice);
      }
      dev = ret - sp.shift;
      sp.periodTotal1 -= dev;
      sp.periodTotal2 -= dev * dev;
      sp.barsSinceReseed -= 1;
      if( moment2 < 0.01 * sp.peakTotal2 || sp.barsSinceReseed <= 0 ) {
         sp.barsSinceReseed = 32 * sp.optInTimePeriod;
         sp.windowStart = sp.i - sp.optInTimePeriod + 1;
         windowPrevPrice = sp.x_inReal[(sp.windowStart - 1) & sp.xMask];
         dev = 0.0;
         for( sp.j = sp.windowStart; sp.j <= sp.i; sp.j += 1 ) {
            price = sp.x_inReal[sp.j & sp.xMask];
            ret = 0.0;
            if( price > 0.0 && windowPrevPrice > 0.0 ) {
               ret = Math.log(price / windowPrevPrice);
            }
            windowPrevPrice = price;
            dev += ret;
         }
         sp.shift = dev * sp.invPeriod;
         windowPrevPrice = sp.x_inReal[(sp.windowStart - 1) & sp.xMask];
         sp.periodTotal1 = 0.0;
         sp.periodTotal2 = 0.0;
         for( sp.j = sp.windowStart; sp.j <= sp.i; sp.j += 1 ) {
            price = sp.x_inReal[sp.j & sp.xMask];
            ret = 0.0;
            if( price > 0.0 && windowPrevPrice > 0.0 ) {
               ret = Math.log(price / windowPrevPrice);
            }
            windowPrevPrice = price;
            dev = ret - sp.shift;
            sp.periodTotal1 += dev;
            sp.periodTotal2 += dev * dev;
         }
         meanDev = sp.periodTotal1 * sp.invPeriod;
         moment2 = sp.periodTotal2 - meanDev * sp.periodTotal1;
         if( moment2 < 0.000001 * sp.periodTotal2 ) {
            sp.shift = ret;
            windowPrevPrice = sp.x_inReal[(sp.windowStart - 1) & sp.xMask];
            sp.periodTotal1 = 0.0;
            sp.periodTotal2 = 0.0;
            for( sp.j = sp.windowStart; sp.j <= sp.i; sp.j += 1 ) {
               price = sp.x_inReal[sp.j & sp.xMask];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - sp.shift;
               sp.periodTotal1 += dev;
               sp.periodTotal2 += dev * dev;
            }
            meanDev = sp.periodTotal1 * sp.invPeriod;
            moment2 = sp.periodTotal2 - meanDev * sp.periodTotal1;
         }
         sp.peakTotal2 = sp.periodTotal2;
         price = sp.x_inReal[sp.windowStart & sp.xMask];
         ret = 0.0;
         if( price > 0.0 && sp.x_inReal[(sp.windowStart - 1) & sp.xMask] > 0.0 ) {
            ret = Math.log(price / sp.x_inReal[(sp.windowStart - 1) & sp.xMask]);
         }
         dev = ret - sp.shift;
         sp.periodTotal1 -= dev;
         sp.periodTotal2 -= dev * dev;
      }
      sp.cur_outReal = (moment2 > 0.0) ? sp.sqrtAnnual * Math.sqrt(moment2 / (sp.dPeriod - 1.0)) : 0.0;
      sp.i += 1;
   }
   private RetCode hvOpenImpl( HvStream sp, double inReal[], int startIdx, int optInTimePeriod, double optInAnnualization, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double shift;
      double periodTotal1;
      double periodTotal2;
      double peakTotal2;
      double price;
      double prevPrice;
      double trailingPrevPrice = 0;
      double windowPrevPrice = 0;
      double ret;
      double dev = 0;
      double dPeriod;
      double invPeriod;
      double meanDev = 0;
      double moment2 = 0;
      double sqrtAnnual;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart = 0;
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
      if( optInAnnualization == REAL_DEFAULT ) {
         optInAnnualization = 2.52e2;
      } else if( !(optInAnnualization >= 0e0 && optInAnnualization <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( startIdx < optInTimePeriod ) {
         startIdx = optInTimePeriod;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      dPeriod = (double)optInTimePeriod;
      invPeriod = 1.0 / dPeriod;
      sqrtAnnual = Math.sqrt(optInAnnualization);
      trailingIdx = startIdx - optInTimePeriod;
      prevPrice = inReal[trailingIdx];
      price = inReal[trailingIdx + 1];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 ) {
         ret = Math.log(price / prevPrice);
      }
      shift = ret;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx + 1; j < startIdx; j += 1 ) {
         price = inReal[j];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      do {
         price = inReal[i];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;
         trailingPrevPrice = inReal[trailingIdx];
         trailingIdx += 1;
         price = inReal[trailingIdx];
         ret = 0.0;
         if( price > 0.0 && trailingPrevPrice > 0.0 ) {
            ret = Math.log(price / trailingPrevPrice);
         }
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - optInTimePeriod + 1;
            windowPrevPrice = inReal[windowStart - 1];
            dev = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev += ret;
            }
            shift = dev * invPeriod;
            windowPrevPrice = inReal[windowStart - 1];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
            if( moment2 < 0.000001 * periodTotal2 ) {
               shift = ret;
               windowPrevPrice = inReal[windowStart - 1];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  price = inReal[j];
                  ret = 0.0;
                  if( price > 0.0 && windowPrevPrice > 0.0 ) {
                     ret = Math.log(price / windowPrevPrice);
                  }
                  windowPrevPrice = price;
                  dev = ret - shift;
                  periodTotal1 += dev;
                  periodTotal2 += dev * dev;
               }
               meanDev = periodTotal1 * invPeriod;
               moment2 = periodTotal2 - meanDev * periodTotal1;
            }
            peakTotal2 = periodTotal2;
            price = inReal[windowStart];
            ret = 0.0;
            if( price > 0.0 && inReal[windowStart - 1] > 0.0 ) {
               ret = Math.log(price / inReal[windowStart - 1]);
            }
            dev = ret - shift;
            periodTotal1 -= dev;
            periodTotal2 -= dev * dev;
         }
         outReal[outIdx++ * outStride] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
         i += 1;
      } while( i <= endIdx );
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
      sp.optInAnnualization = optInAnnualization;
      sp.shift = shift;
      sp.periodTotal1 = periodTotal1;
      sp.periodTotal2 = periodTotal2;
      sp.peakTotal2 = peakTotal2;
      sp.prevPrice = prevPrice;
      sp.dPeriod = dPeriod;
      sp.invPeriod = invPeriod;
      sp.sqrtAnnual = sqrtAnnual;
      sp.trailingIdx = trailingIdx;
      sp.barsSinceReseed = barsSinceReseed;
      sp.j = j;
      sp.windowStart = windowStart;
      sp.i = i;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   private RetCode hvOpenSinkFrame( HvStream sp, double inReal[], int startIdx, int optInTimePeriod, double optInAnnualization, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      double shift;
      double periodTotal1;
      double periodTotal2;
      double peakTotal2;
      double price;
      double prevPrice;
      double trailingPrevPrice;
      double windowPrevPrice = 0;
      double ret;
      double dev;
      double dPeriod;
      double invPeriod;
      double meanDev;
      double moment2;
      double sqrtAnnual;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int windowStart = 0;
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
      if( optInAnnualization == REAL_DEFAULT ) {
         optInAnnualization = 2.52e2;
      } else if( !(optInAnnualization >= 0e0 && optInAnnualization <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( startIdx < optInTimePeriod ) {
         startIdx = optInTimePeriod;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      dPeriod = (double)optInTimePeriod;
      invPeriod = 1.0 / dPeriod;
      sqrtAnnual = Math.sqrt(optInAnnualization);
      trailingIdx = startIdx - optInTimePeriod;
      prevPrice = inReal[trailingIdx];
      price = inReal[trailingIdx + 1];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 ) {
         ret = Math.log(price / prevPrice);
      }
      shift = ret;
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for( j = trailingIdx + 1; j < startIdx; j += 1 ) {
         price = inReal[j];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
      }
      i = startIdx;
      outIdx = 0;
      barsSinceReseed = 32 * optInTimePeriod;
      peakTotal2 = periodTotal2;
      while( i < endIdx ) {
         price = inReal[i];
         ret = 0.0;
         if( price > 0.0 && prevPrice > 0.0 ) {
            ret = Math.log(price / prevPrice);
         }
         prevPrice = price;
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;
         peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;
         trailingPrevPrice = inReal[trailingIdx];
         trailingIdx += 1;
         price = inReal[trailingIdx];
         ret = 0.0;
         if( price > 0.0 && trailingPrevPrice > 0.0 ) {
            ret = Math.log(price / trailingPrevPrice);
         }
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
         barsSinceReseed -= 1;
         if( moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0 ) {
            barsSinceReseed = 32 * optInTimePeriod;
            windowStart = i - optInTimePeriod + 1;
            windowPrevPrice = inReal[windowStart - 1];
            dev = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev += ret;
            }
            shift = dev * invPeriod;
            windowPrevPrice = inReal[windowStart - 1];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
            if( moment2 < 0.000001 * periodTotal2 ) {
               shift = ret;
               windowPrevPrice = inReal[windowStart - 1];
               periodTotal1 = 0.0;
               periodTotal2 = 0.0;
               for( j = windowStart; j <= i; j += 1 ) {
                  price = inReal[j];
                  ret = 0.0;
                  if( price > 0.0 && windowPrevPrice > 0.0 ) {
                     ret = Math.log(price / windowPrevPrice);
                  }
                  windowPrevPrice = price;
                  dev = ret - shift;
                  periodTotal1 += dev;
                  periodTotal2 += dev * dev;
               }
               meanDev = periodTotal1 * invPeriod;
               moment2 = periodTotal2 - meanDev * periodTotal1;
            }
            peakTotal2 = periodTotal2;
            price = inReal[windowStart];
            ret = 0.0;
            if( price > 0.0 && inReal[windowStart - 1] > 0.0 ) {
               ret = Math.log(price / inReal[windowStart - 1]);
            }
            dev = ret - shift;
            periodTotal1 -= dev;
            periodTotal2 -= dev * dev;
         }
         outIdx += 1;
         i += 1;
      }
      price = inReal[i];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 ) {
         ret = Math.log(price / prevPrice);
      }
      prevPrice = price;
      dev = ret - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
      peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
      meanDev = periodTotal1 * invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;
      trailingPrevPrice = inReal[trailingIdx];
      trailingIdx += 1;
      price = inReal[trailingIdx];
      ret = 0.0;
      if( price > 0.0 && trailingPrevPrice > 0.0 ) {
         ret = Math.log(price / trailingPrevPrice);
      }
      dev = ret - shift;
      periodTotal1 -= dev;
      periodTotal2 -= dev * dev;
      barsSinceReseed -= 1;
      if( moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0 ) {
         barsSinceReseed = 32 * optInTimePeriod;
         windowStart = i - optInTimePeriod + 1;
         windowPrevPrice = inReal[windowStart - 1];
         dev = 0.0;
         for( j = windowStart; j <= i; j += 1 ) {
            price = inReal[j];
            ret = 0.0;
            if( price > 0.0 && windowPrevPrice > 0.0 ) {
               ret = Math.log(price / windowPrevPrice);
            }
            windowPrevPrice = price;
            dev += ret;
         }
         shift = dev * invPeriod;
         windowPrevPrice = inReal[windowStart - 1];
         periodTotal1 = 0.0;
         periodTotal2 = 0.0;
         for( j = windowStart; j <= i; j += 1 ) {
            price = inReal[j];
            ret = 0.0;
            if( price > 0.0 && windowPrevPrice > 0.0 ) {
               ret = Math.log(price / windowPrevPrice);
            }
            windowPrevPrice = price;
            dev = ret - shift;
            periodTotal1 += dev;
            periodTotal2 += dev * dev;
         }
         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;
         if( moment2 < 0.000001 * periodTotal2 ) {
            shift = ret;
            windowPrevPrice = inReal[windowStart - 1];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j = windowStart; j <= i; j += 1 ) {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 ) {
                  ret = Math.log(price / windowPrevPrice);
               }
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
         }
         peakTotal2 = periodTotal2;
         price = inReal[windowStart];
         ret = 0.0;
         if( price > 0.0 && inReal[windowStart - 1] > 0.0 ) {
            ret = Math.log(price / inReal[windowStart - 1]);
         }
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
      }
      outReal[0] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
      outIdx += 1;
      i += 1;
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
      sp.optInAnnualization = optInAnnualization;
      sp.shift = shift;
      sp.periodTotal1 = periodTotal1;
      sp.periodTotal2 = periodTotal2;
      sp.peakTotal2 = peakTotal2;
      sp.prevPrice = prevPrice;
      sp.dPeriod = dPeriod;
      sp.invPeriod = invPeriod;
      sp.sqrtAnnual = sqrtAnnual;
      sp.trailingIdx = trailingIdx;
      sp.barsSinceReseed = barsSinceReseed;
      sp.j = j;
      sp.windowStart = windowStart;
      sp.i = i;
      sp.xMask = physX - 1;
      sp.x_inReal = capX_inReal;
      sp.cur_outReal = outReal[0];
      return RetCode.SUCCESS;
   }
   /* hvOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   HvStream hvOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, double optInAnnualization, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      HvStream sp = new HvStream(this);
      RetCode retCode = hvOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("HV openAndFill", inReal.length, startIdx, hvLookback(optInTimePeriod, optInAnnualization));
      }
      throw streamFailure("HV openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind hvOpen (composition seam). */
   HvStream hvOpenInternal( double inReal[], int startIdx, int optInTimePeriod, double optInAnnualization )
   {
      HvStream sp = new HvStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = hvOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, sink_outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("HV open", inReal.length, startIdx, hvLookback(optInTimePeriod, optInAnnualization));
      }
      throw streamFailure("HV open", retCode);
   }
   /**
    * Open a live HV stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#hv} at that bar.
    * <p>The history must hold at least {@code hvLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link Core#REAL_DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public HvStream hvOpen( double inReal[], int optInTimePeriod, double optInAnnualization )
   {
      requireArgument("HV open", "inReal", inReal);
      requireHistory("HV open", inReal.length);
      return hvOpenInternal(inReal, 0, optInTimePeriod, optInAnnualization);
   }
   /**
    * {@link Core#hvOpen} that also fills the output array(s) bit-identically
    * to {@link Core#hv} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link HvStream#outRange()}.
    */
   public HvStream hvOpenAndFill( double inReal[], int optInTimePeriod, double optInAnnualization, double outReal[] )
   {
      requireArgument("HV openAndFill", "inReal", inReal);
      requireHistory("HV openAndFill", inReal.length);
      int guardOutLen = openFillCount("HV openAndFill", inReal.length, hvLookback(optInTimePeriod, optInAnnualization));
      requireLength("HV openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("HV openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return hvOpenAndFillInternal(inReal, 0, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
   }
