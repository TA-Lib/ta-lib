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
 *  090426 MF,CC  Initial version (#370).
 *  092526 MF,CC  #446 exact zero total on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero count.
 *  102326 MF,CC  #554 rare reset, zero run as a mask, output first.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC  Stream divides by the period converted once (#690).
 */

   /**
    * Number of leading input bars {@link Core#rvol} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of preceding bars averaged to form the
    *        baseline (default 20; range 1..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int rvolLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#rvol}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of preceding bars averaged to form the
    *        baseline (default 20; range 1..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int rvolDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( rvolLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode rvolImpl( int startIdx,
                     int endIdx,
                     double inVolume[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double periodTotal;
      double baseline;
      double todayVolume;
      double trailingVolume;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      int runEndIdx;
      int resumInterval;
      int nullRun;
      int liveIn;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* One bar more than a moving average of the same period: today is excluded
       * from its own baseline.
       */
      lookbackTotal = (int)optInTimePeriod;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      trailingIdx = startIdx - lookbackTotal;
      /* sma.c's copy at period 1. */
      if( optInTimePeriod == 1 ) {
         i = startIdx;
         outIdx = 0;
         while( i <= endIdx ) {
            trailingVolume = (double)inVolume[trailingIdx];
            trailingIdx = trailingIdx + 1;
            baseline = trailingVolume;
            todayVolume = (double)inVolume[i];
            i = i + 1;
            outReal[outIdx] = todayVolume / baseline;
            outIdx = outIdx + 1;
         }
      } else {
         periodTotal = 0.0;
         /* Consecutive zero-volume bars, ending at the last one added. Once they
          * fill a window the total is exactly zero, where add-then-subtract would
          * leave the rounding residue of the volumes that departed, of either sign.
          * The run advances through a mask: as a select or a product gcc compiles
          * it to a branch that mispredicts on scattered zero volumes. The test is
          * fabs(v) <= 0.0 rather than == 0.0: the same result, NaN included, from
          * one flag instead of two.
          */
         nullRun = 0;
         i = trailingIdx;
         while( i < startIdx ) {
            periodTotal += (double)inVolume[i];
            liveIn = (Math.abs(inVolume[i]) <= 0.0) ? 0 : 1;
            nullRun = (nullRun + 1) & (liveIn - 1);
            i = i + 1;
         }
         /* Up to the first dead window, sma.c's running sum and re-sum make each
          * baseline bit-identical to the moving average of the same period at the
          * previous bar; another order differs only in the last ulp, so no
          * tolerance can tell the two apart. Each bar steps the total by the bar
          * before it, so the re-sum lands where sma.c's does, one bar back.
          */
         resumInterval = 4096;
         while( resumInterval < 32 * (int)optInTimePeriod ) {
            resumInterval <<= 1;
         }
         trailingVolume = (double)inVolume[trailingIdx];
         trailingIdx = trailingIdx + 1;
         todayVolume = (double)inVolume[i];
         i = i + 1;
         outIdx = 0;
         outReal[outIdx] = todayVolume / (periodTotal / (double)optInTimePeriod);
         outIdx = outIdx + 1;
         runEndIdx = startIdx + resumInterval - 1;
         while( i <= endIdx ) {
            if( runEndIdx > endIdx ) {
               runEndIdx = endIdx;
            }
            while( i <= runEndIdx ) {
               periodTotal += todayVolume - trailingVolume;
               liveIn = (Math.abs(todayVolume) <= 0.0) ? 0 : 1;
               nullRun = (nullRun + 1) & (liveIn - 1);
               if( nullRun >= optInTimePeriod ) {
                  periodTotal = 0.0;
               }
               /* Both reads precede the store: input and output may be one buffer. */
               trailingVolume = (double)inVolume[trailingIdx];
               trailingIdx = trailingIdx + 1;
               baseline = periodTotal / (double)optInTimePeriod;
               todayVolume = (double)inVolume[i];
               i = i + 1;
               outReal[outIdx] = todayVolume / baseline;
               outIdx = outIdx + 1;
            }
            if( i <= endIdx ) {
               t0 = trailingVolume;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = i - 1 - (int)(optInTimePeriod - 1);
               while( j + 3 < i - 1 ) {
                  t1 += (double)inVolume[j];
                  t2 += (double)inVolume[j + 1];
                  t3 += (double)inVolume[j + 2];
                  t0 += (double)inVolume[j + 3];
                  j += 4;
               }
               if( j < i - 1 ) {
                  t1 += (double)inVolume[j];
               }
               if( j + 1 < i - 1 ) {
                  t2 += (double)inVolume[j + 1];
               }
               if( j + 2 < i - 1 ) {
                  t3 += (double)inVolume[j + 2];
               }
               for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               periodTotal = t0 + t1 + (t2 + t3);
               runEndIdx = i + resumInterval - 1;
            }
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode rvolImpl( int startIdx,
                     int endIdx,
                     float inVolume[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double periodTotal;
      double baseline;
      double todayVolume;
      double trailingVolume;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      int runEndIdx;
      int resumInterval;
      int nullRun;
      int liveIn;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = (int)optInTimePeriod;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      trailingIdx = startIdx - lookbackTotal;
      if( optInTimePeriod == 1 ) {
         i = startIdx;
         outIdx = 0;
         while( i <= endIdx ) {
            trailingVolume = (double)inVolume[trailingIdx];
            trailingIdx = trailingIdx + 1;
            baseline = trailingVolume;
            todayVolume = (double)inVolume[i];
            i = i + 1;
            outReal[outIdx] = todayVolume / baseline;
            outIdx = outIdx + 1;
         }
      } else {
         periodTotal = 0.0;
         nullRun = 0;
         i = trailingIdx;
         while( i < startIdx ) {
            periodTotal += (double)inVolume[i];
            liveIn = (Math.abs((double)inVolume[i]) <= 0.0) ? 0 : 1;
            nullRun = (nullRun + 1) & (liveIn - 1);
            i = i + 1;
         }
         resumInterval = 4096;
         while( resumInterval < 32 * (int)optInTimePeriod ) {
            resumInterval <<= 1;
         }
         trailingVolume = (double)inVolume[trailingIdx];
         trailingIdx = trailingIdx + 1;
         todayVolume = (double)inVolume[i];
         i = i + 1;
         outIdx = 0;
         outReal[outIdx] = todayVolume / (periodTotal / (double)optInTimePeriod);
         outIdx = outIdx + 1;
         runEndIdx = startIdx + resumInterval - 1;
         while( i <= endIdx ) {
            if( runEndIdx > endIdx ) {
               runEndIdx = endIdx;
            }
            while( i <= runEndIdx ) {
               periodTotal += todayVolume - trailingVolume;
               liveIn = (Math.abs(todayVolume) <= 0.0) ? 0 : 1;
               nullRun = (nullRun + 1) & (liveIn - 1);
               if( nullRun >= optInTimePeriod ) {
                  periodTotal = 0.0;
               }
               trailingVolume = (double)inVolume[trailingIdx];
               trailingIdx = trailingIdx + 1;
               baseline = periodTotal / (double)optInTimePeriod;
               todayVolume = (double)inVolume[i];
               i = i + 1;
               outReal[outIdx] = todayVolume / baseline;
               outIdx = outIdx + 1;
            }
            if( i <= endIdx ) {
               t0 = trailingVolume;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = i - 1 - (int)(optInTimePeriod - 1);
               while( j + 3 < i - 1 ) {
                  t1 += (double)inVolume[j];
                  t2 += (double)inVolume[j + 1];
                  t3 += (double)inVolume[j + 2];
                  t0 += (double)inVolume[j + 3];
                  j += 4;
               }
               if( j < i - 1 ) {
                  t1 += (double)inVolume[j];
               }
               if( j + 1 < i - 1 ) {
                  t2 += (double)inVolume[j + 1];
               }
               if( j + 2 < i - 1 ) {
                  t3 += (double)inVolume[j + 2];
               }
               for( j = (int)optInTimePeriod & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               periodTotal = t0 + t1 + (t2 + t3);
               runEndIdx = i + resumInterval - 1;
            }
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Relative Volume: today's volume as a ratio to the average volume of the
    * bars that came before it. A value of 1 means the bar traded exactly its
    * recent average, above 1 means unusual participation, below 1 means the
    * move is thin. Because the current bar is excluded from its own baseline, a
    * volume spike shows up at full size instead of being diluted by the average
    * it is compared against. Read it as a confirmation filter rather than a
    * direction signal: it says how much conviction is behind a price move, not
    * which way. Breakouts on a high ratio are the ones that tend to follow
    * through; the same breakout near 1 is the one to distrust.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/rvol">ta-lib.org/functions/rvol</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The baseline is the mean of the N bars <i>preceding</i> the current one, so RVOL needs one bar more than a moving average of the same period before it emits a value.</li>
    * <li>A window in which every bar traded nothing has a baseline of zero and no defined ratio: that element is ±Inf, or NaN when the current bar is also zero. Real volume is non-negative, so this only happens on a dead window — an instrument that did not trade at all, or a series carrying no volume, such as a cash-index feed.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#rvolLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inVolume Volume of each bar.
    * @param optInTimePeriod Number of preceding bars averaged to form the
    *        baseline (default 20; range 1..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param outReal Ratio of the current bar's volume to the average of the
    *        preceding window. Must hold at least
    *        {@code endIdx - max(startIdx, rvolLookback(...)) + 1} values, and never be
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
    * @see Core#obv
    * @see Core#pvo
    * @see Core#vwma
    * @see Core#sma
    */
   public OutRange rvol( int startIdx,
                         int endIdx,
                         double inVolume[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("RVOL", startIdx, endIdx);
      int guardStart = clampedStart("RVOL", startIdx, rvolLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("RVOL", "inVolume", inVolume, guardInLen);
      requireLength("RVOL", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = rvolImpl(startIdx, endIdx, inVolume, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("RVOL", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Relative Volume: today's volume as a ratio to the average volume of the
    * bars that came before it. A value of 1 means the bar traded exactly its
    * recent average, above 1 means unusual participation, below 1 means the
    * move is thin. Because the current bar is excluded from its own baseline, a
    * volume spike shows up at full size instead of being diluted by the average
    * it is compared against. Read it as a confirmation filter rather than a
    * direction signal: it says how much conviction is behind a price move, not
    * which way. Breakouts on a high ratio are the ones that tend to follow
    * through; the same breakout near 1 is the one to distrust.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/rvol">ta-lib.org/functions/rvol</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The baseline is the mean of the N bars <i>preceding</i> the current one, so RVOL needs one bar more than a moving average of the same period before it emits a value.</li>
    * <li>A window in which every bar traded nothing has a baseline of zero and no defined ratio: that element is ±Inf, or NaN when the current bar is also zero. Real volume is non-negative, so this only happens on a dead window — an instrument that did not trade at all, or a series carrying no volume, such as a cash-index feed.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#rvolLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inVolume Volume of each bar.
    * @param optInTimePeriod Number of preceding bars averaged to form the
    *        baseline (default 20; range 1..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param outReal Ratio of the current bar's volume to the average of the
    *        preceding window. Must hold at least
    *        {@code endIdx - max(startIdx, rvolLookback(...)) + 1} values, and never be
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
    * @see Core#obv
    * @see Core#pvo
    * @see Core#vwma
    * @see Core#sma
    */
   public OutRange rvol( int startIdx,
                         int endIdx,
                         float inVolume[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("RVOL", startIdx, endIdx);
      int guardStart = clampedStart("RVOL", startIdx, rvolLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("RVOL", "inVolume", inVolume, guardInLen);
      requireLength("RVOL", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = rvolImpl(startIdx, endIdx, inVolume, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("RVOL", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using rvol_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live RVOL stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#rvol} over the same series.
    * Open with {@link Core#rvolOpen}; there is no close — the handle is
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
   public static final class RvolStream {
      private int optInTimePeriod;
      private double periodTotal;
      private double trailingVolume;
      private double periodReal;
      private int nullRun;
      private int resumIntervalMask;
      private int advancedCount;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_inVolume;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private RvolStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#rvol} reports over the same bars: the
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
            throw failure("RVOL advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private RvolStream( RvolStream other ) {
         this.optInTimePeriod = other.optInTimePeriod;
         this.periodTotal = other.periodTotal;
         this.trailingVolume = other.trailingVolume;
         this.periodReal = other.periodReal;
         this.nullRun = other.nullRun;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_inVolume = other.ring_trailingIdx_inVolume.clone();
         this.cur_outReal = other.cur_outReal;
         this.nextEvent = other.nextEvent;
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
      public double update( double inVolume ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inVolume) ) {
            Core.rvolStepImpl(this, inVolume);
            this.outRangeCount++;
         } else {
            updateEvent(inVolume);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 )
            this.periodTotal = rvolRefresh(this);
         int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inVolume ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("RVOL update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inVolume) )
            throw nonFiniteBar("RVOL update", "inVolume");
         Core.rvolStepImpl(this, inVolume);
         this.outRangeCount++;
         runEvents();
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inVolume ) {
         if( !Double.isFinite(inVolume) )
            throw nonFiniteBar("RVOL peek", "inVolume");
         RvolStream sp = this;
         double baseline;
         double todayVolume;
         double cur_outReal;
         double trailingVolume;
         baseline = sp.periodTotal / sp.periodReal;
         trailingVolume = (double)sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
         baseline = (sp.optInTimePeriod == 1) ? trailingVolume : baseline;
         todayVolume = (double)inVolume;
         cur_outReal = todayVolume / baseline;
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
      public RvolStream clone() {
         return new RvolStream(this);
      }
   }
   private static double rvolRefresh( RvolStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = sp.trailingVolume;
      for( j = sp.optInTimePeriod; j >= 2; j -= 1 ) {
         tempReal = t0 + (double)sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      tempReal = t0 + t1 + (t2 + t3);
      /* Through j: for a plain i - 1 a stream copies every bar into its handle. */
      j = 1;
      tempReal += (double)sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.trailingVolume;
      if( sp.nullRun >= sp.optInTimePeriod ) {
         tempReal = 0.0;
      }
      return tempReal;
   }

   private static void rvolStepImpl( RvolStream sp, double inVolume )
   {
      double baseline;
      double todayVolume;
      int liveIn;
      int ringPosL_trailingIdx;
      int ringCapL_trailingIdx;
      baseline = sp.periodTotal / sp.periodReal;
      sp.trailingVolume = (double)sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
      baseline = (sp.optInTimePeriod == 1) ? sp.trailingVolume : baseline;
      todayVolume = (double)inVolume;
      sp.cur_outReal = todayVolume / baseline;
      sp.periodTotal += todayVolume - sp.trailingVolume;
      liveIn = (Math.abs(todayVolume) <= 0.0) ? 0 : 1;
      sp.nullRun = (sp.nullRun + 1) & (liveIn - 1);
      if( sp.nullRun >= sp.optInTimePeriod ) {
         sp.periodTotal = 0.0;
      }
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inVolume[ringPosL_trailingIdx] = inVolume;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private RetCode rvolOpenImpl( RvolStream sp, double inVolume[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double periodTotal;
      double baseline;
      double todayVolume;
      double trailingVolume;
      int i;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      double tempReal = 0;
      double periodReal;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      int j = 0;
      int resumInterval;
      int barsUntilResum;
      int nullRun;
      int liveIn;
      int historyLen = inVolume.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackTotal = (int)optInTimePeriod;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      trailingIdx = startIdx - lookbackTotal;
      periodTotal = 0.0;
      nullRun = 0;
      i = trailingIdx;
      while( i < startIdx ) {
         periodTotal += (double)inVolume[i];
         liveIn = (Math.abs(inVolume[i]) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (liveIn - 1);
         i = i + 1;
      }
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      outIdx = 0;
      periodReal = (double)optInTimePeriod;
      baseline = periodTotal / periodReal;
      trailingVolume = (double)inVolume[trailingIdx];
      trailingIdx = trailingIdx + 1;
      baseline = (optInTimePeriod == 1) ? trailingVolume : baseline;
      todayVolume = (double)inVolume[i];
      i = i + 1;
      outReal[outIdx * outStride] = todayVolume / baseline;
      outIdx += 1;
      periodTotal += todayVolume - trailingVolume;
      liveIn = (Math.abs(todayVolume) <= 0.0) ? 0 : 1;
      nullRun = (nullRun + 1) & (liveIn - 1);
      if( nullRun >= optInTimePeriod ) {
         periodTotal = 0.0;
      }
      barsUntilResum = resumInterval;
      /* The output reads the carried total and the step moves it after, so a
       * peek divides a total no step of its own changed. The re-sum lands where
       * the batch's does: it re-sums the window the previous output divided,
       * from the bar that left it, then takes that output's step again.
       */
      while( i <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = trailingVolume;
            for( j = optInTimePeriod; j >= 2; j -= 1 ) {
               tempReal = t0 + (double)inVolume[i - j];
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            tempReal = t0 + t1 + (t2 + t3);
            /* Through j: for a plain i - 1 a stream copies every bar into its handle. */
            j = 1;
            tempReal += (double)inVolume[i - j] - trailingVolume;
            if( nullRun >= optInTimePeriod ) {
               tempReal = 0.0;
            }
            periodTotal = tempReal;
         }
         baseline = periodTotal / periodReal;
         trailingVolume = (double)inVolume[trailingIdx];
         trailingIdx = trailingIdx + 1;
         baseline = (optInTimePeriod == 1) ? trailingVolume : baseline;
         todayVolume = (double)inVolume[i];
         i = i + 1;
         outReal[outIdx * outStride] = todayVolume / baseline;
         outIdx += 1;
         periodTotal += todayVolume - trailingVolume;
         liveIn = (Math.abs(todayVolume) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (liveIn - 1);
         if( nullRun >= optInTimePeriod ) {
            periodTotal = 0.0;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingIdx = i - trailingIdx;
      if( cap_trailingIdx < 1 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingIdx < (int)(optInTimePeriod) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inVolume = new double[allocN_trailingIdx];
      System.arraycopy(inVolume, historyLen - cap_trailingIdx, capRing_trailingIdx_inVolume, 0, cap_trailingIdx);
      sp.optInTimePeriod = optInTimePeriod;
      sp.periodTotal = periodTotal;
      sp.trailingVolume = trailingVolume;
      sp.periodReal = periodReal;
      sp.nullRun = nullRun;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inVolume = capRing_trailingIdx_inVolume;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* rvolOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   RvolStream rvolOpenAndFillInternal( double inVolume[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      RvolStream sp = new RvolStream();
      RetCode retCode = rvolOpenImpl(sp, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("RVOL openAndFill", inVolume.length, startIdx, rvolLookback(optInTimePeriod));
      }
      throw streamFailure("RVOL openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind rvolOpen (composition seam). */
   RvolStream rvolOpenInternal( double inVolume[], int startIdx, int optInTimePeriod )
   {
      RvolStream sp = new RvolStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = rvolOpenImpl(sp, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("RVOL open", inVolume.length, startIdx, rvolLookback(optInTimePeriod));
      }
      throw streamFailure("RVOL open", retCode);
   }
   /**
    * Open a live RVOL stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#rvol} at that bar.
    * <p>The history must hold at least {@code rvolLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public RvolStream rvolOpen( double inVolume[], int optInTimePeriod )
   {
      requireArgument("RVOL open", "inVolume", inVolume);
      requireHistory("RVOL open", inVolume.length);
      return rvolOpenInternal(inVolume, 0, optInTimePeriod);
   }
   /**
    * {@link Core#rvolOpen} that also fills the output array(s) bit-identically
    * to {@link Core#rvol} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link RvolStream#outRange()}.
    */
   public RvolStream rvolOpenAndFill( double inVolume[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("RVOL openAndFill", "inVolume", inVolume);
      requireHistory("RVOL openAndFill", inVolume.length);
      int guardOutLen = openFillCount("RVOL openAndFill", inVolume.length, rvolLookback(optInTimePeriod));
      requireLength("RVOL openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inVolume ) {
         throw streamFailure("RVOL openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return rvolOpenAndFillInternal(inVolume, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
