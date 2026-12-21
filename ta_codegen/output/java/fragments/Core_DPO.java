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
 *  090426 MF,CC  Initial version (#363).
 *  100126 MF,CC  Display shift (#489).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

   /**
    * Number of leading input bars {@link Core#dpo} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars spanned by the moving average being
    *        removed; the displacement is derived from it (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int dpoLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      /* The max is load-bearing, not cosmetic. The displaced read reaches back
       * optInTimePeriod/2+1 bars, which exceeds the moving average's own
       * optInTimePeriod-1 at a period of 2, and a bare optInTimePeriod-1 would
       * then read inReal[-1].
       */
      return Math.max(optInTimePeriod - 1, optInTimePeriod / 2 + 1) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#dpo}.
    * <p>The values are never shifted: this describes the drawing only.
    *
    * @param optInTimePeriod Number of bars spanned by the moving average being
    *        removed; the displacement is derived from it (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int dpoDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( dpoLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      /* The value computed at a bar detrends the price this many bars back,
       * which is where a chart draws it.
       */
      return -(optInTimePeriod / 2 + 1) ;

   }
   RetCode dpoImpl( int startIdx,
                    int endIdx,
                    double inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double periodTotal;
      double trailingValue;
      double dispVal;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int dispIdx;
      int lookbackTotal;
      int smaLookback;
      int runEndIdx;
      int resumInterval;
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
      /* The running sum, its re-sum and the divide follow
       * ta_codegen/input/sma/sma.c, so every output is bit-for-bit a TA_SMA
       * anchored at the same startIdx: the composite differential in test_dpo.c
       * is a memcmp. The leaving value starts at 0.0, so the first step is the
       * exact add that ends sma.c's seed.
       */
      lookbackTotal = dpoLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      smaLookback = optInTimePeriod - 1;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - smaLookback;
      dispIdx = startIdx - (optInTimePeriod / 2 + 1);
      i = trailingIdx;
      while( i < startIdx ) {
         periodTotal += inReal[i];
         i = i + 1;
      }
      trailingValue = 0.0;
      outIdx = 0;
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         trailingIdx = i - smaLookback;
         while( i <= runEndIdx ) {
            periodTotal += inReal[i] - trailingValue;
            i = i + 1;
            trailingValue = inReal[trailingIdx];
            trailingIdx = trailingIdx + 1;
            /* Both reads precede the store. Either cursor can EQUAL outIdx -- the
             * displaced one whenever startIdx equals the displacement, the trailing
             * one whenever startIdx sits at the lookback -- so a store hoisted above
             * them would read back what it had just overwritten when the caller
             * aliases outReal over inReal.
             */
            dispVal = inReal[dispIdx];
            dispIdx = dispIdx + 1;
            outReal[outIdx] = dispVal - periodTotal / (double)optInTimePeriod;
            outIdx = outIdx + 1;
         }
         /* sma.c's re-sum of the previous window, in its order. */
         if( i <= endIdx ) {
            t0 = trailingValue;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - smaLookback;
            while( j + 3 < i ) {
               t1 += inReal[j];
               t2 += inReal[j + 1];
               t3 += inReal[j + 2];
               t0 += inReal[j + 3];
               j += 4;
            }
            if( j < i ) {
               t1 += inReal[j];
            }
            if( j + 1 < i ) {
               t2 += inReal[j + 1];
            }
            if( j + 2 < i ) {
               t3 += inReal[j + 2];
            }
            for( j = optInTimePeriod & 3; j > 0; j -= 1 ) {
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
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode dpoImpl( int startIdx,
                    int endIdx,
                    float inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double periodTotal;
      double trailingValue;
      double dispVal;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int dispIdx;
      int lookbackTotal;
      int smaLookback;
      int runEndIdx;
      int resumInterval;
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
      lookbackTotal = dpoLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      smaLookback = optInTimePeriod - 1;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - smaLookback;
      dispIdx = startIdx - (optInTimePeriod / 2 + 1);
      i = trailingIdx;
      while( i < startIdx ) {
         periodTotal += (double)inReal[i];
         i = i + 1;
      }
      trailingValue = 0.0;
      outIdx = 0;
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         trailingIdx = i - smaLookback;
         while( i <= runEndIdx ) {
            periodTotal += (double)inReal[i] - trailingValue;
            i = i + 1;
            trailingValue = (double)inReal[trailingIdx];
            trailingIdx = trailingIdx + 1;
            dispVal = (double)inReal[dispIdx];
            dispIdx = dispIdx + 1;
            outReal[outIdx] = dispVal - periodTotal / (double)optInTimePeriod;
            outIdx = outIdx + 1;
         }
         if( i <= endIdx ) {
            t0 = trailingValue;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - smaLookback;
            while( j + 3 < i ) {
               t1 += (double)inReal[j];
               t2 += (double)inReal[j + 1];
               t3 += (double)inReal[j + 2];
               t0 += (double)inReal[j + 3];
               j += 4;
            }
            if( j < i ) {
               t1 += (double)inReal[j];
            }
            if( j + 1 < i ) {
               t2 += (double)inReal[j + 1];
            }
            if( j + 2 < i ) {
               t3 += (double)inReal[j + 2];
            }
            for( j = optInTimePeriod & 3; j > 0; j -= 1 ) {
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
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Detrended Price Oscillator: the price a half-cycle back, less the moving
    * average that spans the cycle. Removing the average removes the trend,
    * leaving the shorter oscillation that the trend was hiding. It crosses zero
    * as price crosses its own average, so peaks and troughs mark the cycle
    * rather than the direction of the market. The distance between successive
    * peaks estimates the cycle length, and the amplitude is in price units, so
    * it is comparable across time only for one instrument.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dpo">ta-lib.org/functions/dpo</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The value is emitted at the bar whose moving average produced it. Charting packages usually draw it {@code t} bars to the left instead, which is a plotting convention rather than a different series; a caller wanting that view shifts {@code outReal} itself, by the display shift the function reports, {@code -t}.</li>
    * <li>A causal variant, {@code P[i] - SMA(P, optInTimePeriod)[i - t]}, displaces the average instead of the price. It is a genuinely different series, not a re-indexing of this one, and is not implemented here.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#dpoLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/value series, canonically the close.
    * @param optInTimePeriod Number of bars spanned by the moving average being
    *        removed; the displacement is derived from it (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Detrended Price Oscillator value, in the units of the
    *        input. Must hold at least
    *        {@code endIdx - max(startIdx, dpoLookback(...)) + 1} values, and never be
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
    * @see Core#sma
    * @see Core#mom
    * @see Core#apo
    */
   public OutRange dpo( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("DPO", startIdx, endIdx);
      int guardStart = clampedStart("DPO", startIdx, dpoLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DPO", "inReal", inReal, guardInLen);
      requireLength("DPO", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = dpoImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DPO", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Detrended Price Oscillator: the price a half-cycle back, less the moving
    * average that spans the cycle. Removing the average removes the trend,
    * leaving the shorter oscillation that the trend was hiding. It crosses zero
    * as price crosses its own average, so peaks and troughs mark the cycle
    * rather than the direction of the market. The distance between successive
    * peaks estimates the cycle length, and the amplitude is in price units, so
    * it is comparable across time only for one instrument.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dpo">ta-lib.org/functions/dpo</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The value is emitted at the bar whose moving average produced it. Charting packages usually draw it {@code t} bars to the left instead, which is a plotting convention rather than a different series; a caller wanting that view shifts {@code outReal} itself, by the display shift the function reports, {@code -t}.</li>
    * <li>A causal variant, {@code P[i] - SMA(P, optInTimePeriod)[i - t]}, displaces the average instead of the price. It is a genuinely different series, not a re-indexing of this one, and is not implemented here.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#dpoLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/value series, canonically the close.
    * @param optInTimePeriod Number of bars spanned by the moving average being
    *        removed; the displacement is derived from it (default 20; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Detrended Price Oscillator value, in the units of the
    *        input. Must hold at least
    *        {@code endIdx - max(startIdx, dpoLookback(...)) + 1} values, and never be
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
    * @see Core#sma
    * @see Core#mom
    * @see Core#apo
    */
   public OutRange dpo( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("DPO", startIdx, endIdx);
      int guardStart = clampedStart("DPO", startIdx, dpoLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DPO", "inReal", inReal, guardInLen);
      requireLength("DPO", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = dpoImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DPO", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using dpo_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live DPO stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#dpo} over the same series.
    * Open with {@link Core#dpoOpen}; there is no close — the handle is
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
   public static final class DpoStream {
      private Core core;
      private int optInTimePeriod;
      private double periodTotal;
      private int smaLookback;
      private int resumIntervalMask;
      private int advancedCount;
      private int ringPos_dispIdx;
      private int ringCap_dispIdx;
      private double[] ring_dispIdx_inReal;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private DpoStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#dpo} reports over the same bars: the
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
            throw failure("DPO advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private DpoStream( DpoStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.periodTotal = other.periodTotal;
         this.smaLookback = other.smaLookback;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_dispIdx = other.ringPos_dispIdx;
         this.ringCap_dispIdx = other.ringCap_dispIdx;
         this.ring_dispIdx_inReal = other.ring_dispIdx_inReal.clone();
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_inReal = other.ring_trailingIdx_inReal.clone();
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
      public double update( double inReal ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inReal) ) {
            core.dpoStepImpl(this, inReal);
            this.outRangeCount++;
         } else {
            updateEvent(inReal);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 )
            this.periodTotal = dpoRefresh(this);
         int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inReal ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("DPO update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("DPO update", "inReal");
         core.dpoStepImpl(this, inReal);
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
      public double peek( double inReal ) {
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("DPO peek", "inReal");
         DpoStream sp = this;
         double sum;
         double cur_outReal;
         double periodTotal = sp.periodTotal;
         sum = periodTotal + (inReal - sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
         cur_outReal = sp.ring_dispIdx_inReal[sp.ringPos_dispIdx] - sum / (double)sp.optInTimePeriod;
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
      public DpoStream clone() {
         return new DpoStream(this);
      }
   }
   private static double dpoRefresh( DpoStream sp )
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
      t3 = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
      for( j = sp.smaLookback; j >= 1; j -= 1 ) {
         tempReal = t0 + sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private void dpoStepImpl( DpoStream sp, double inReal )
   {
      double sum;
      int ringPosL_dispIdx;
      int ringPosL_trailingIdx;
      int ringCapL_dispIdx;
      int ringCapL_trailingIdx;
      sum = sp.periodTotal + (inReal - sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
      sp.periodTotal = sum;
      sp.cur_outReal = sp.ring_dispIdx_inReal[sp.ringPos_dispIdx] - sum / (double)sp.optInTimePeriod;
      ringCapL_dispIdx = sp.ringCap_dispIdx;
      ringPosL_dispIdx = sp.ringPos_dispIdx;
      sp.ring_dispIdx_inReal[ringPosL_dispIdx] = inReal;
      ringPosL_dispIdx = ringPosL_dispIdx + 1;
      ringPosL_dispIdx = ringPosL_dispIdx & (ringPosL_dispIdx - ringCapL_dispIdx >> 31);
      sp.ringPos_dispIdx = ringPosL_dispIdx;
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private RetCode dpoOpenImpl( DpoStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double periodTotal;
      double sum = 0;
      double tempReal = 0;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      int i;
      int j = 0;
      int outIdx;
      int trailingIdx;
      int dispIdx;
      int lookbackTotal;
      int smaLookback;
      int resumInterval;
      int barsUntilResum;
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
      lookbackTotal = dpoLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      smaLookback = optInTimePeriod - 1;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - smaLookback;
      dispIdx = startIdx - (optInTimePeriod / 2 + 1);
      i = trailingIdx;
      while( i <= startIdx ) {
         periodTotal += inReal[i];
         i = i + 1;
      }
      outIdx = 0;
      outReal[outIdx * outStride] = inReal[dispIdx] - periodTotal / (double)optInTimePeriod;
      dispIdx += 1;
      outIdx += 1;
      barsUntilResum = resumInterval;
      /* sma.c's stream: the leaving value read at its step, the re-sum from the
       * bars before i.
       */
      while( i <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = inReal[trailingIdx];
            for( j = i - smaLookback; j < i; j += 1 ) {
               tempReal = t0 + inReal[j];
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            periodTotal = t0 + t1 + (t2 + t3);
         }
         sum = periodTotal + (inReal[i] - inReal[trailingIdx]);
         periodTotal = sum;
         i = i + 1;
         trailingIdx = trailingIdx + 1;
         outReal[outIdx * outStride] = inReal[dispIdx] - sum / (double)optInTimePeriod;
         dispIdx += 1;
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int cap_dispIdx = i - dispIdx;
      if( cap_dispIdx < 1 || cap_dispIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_dispIdx = (cap_dispIdx > 0)? cap_dispIdx : 1;
      double[] capRing_dispIdx_inReal = new double[allocN_dispIdx];
      System.arraycopy(inReal, historyLen - cap_dispIdx, capRing_dispIdx_inReal, 0, cap_dispIdx);
      int cap_trailingIdx = i - trailingIdx;
      if( cap_trailingIdx < 1 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingIdx < (int)(smaLookback) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inReal = new double[allocN_trailingIdx];
      System.arraycopy(inReal, historyLen - cap_trailingIdx, capRing_trailingIdx_inReal, 0, cap_trailingIdx);
      sp.optInTimePeriod = optInTimePeriod;
      sp.periodTotal = periodTotal;
      sp.smaLookback = smaLookback;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_dispIdx = 0;
      sp.ringCap_dispIdx = cap_dispIdx;
      sp.ring_dispIdx_inReal = capRing_dispIdx_inReal;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* dpoOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   DpoStream dpoOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      DpoStream sp = new DpoStream(this);
      RetCode retCode = dpoOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DPO openAndFill", inReal.length, startIdx, dpoLookback(optInTimePeriod));
      }
      throw streamFailure("DPO openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind dpoOpen (composition seam). */
   DpoStream dpoOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      DpoStream sp = new DpoStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = dpoOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DPO open", inReal.length, startIdx, dpoLookback(optInTimePeriod));
      }
      throw streamFailure("DPO open", retCode);
   }
   /**
    * Open a live DPO stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#dpo} at that bar.
    * <p>The history must hold at least {@code dpoLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public DpoStream dpoOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("DPO open", "inReal", inReal);
      requireHistory("DPO open", inReal.length);
      return dpoOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#dpoOpen} that also fills the output array(s) bit-identically
    * to {@link Core#dpo} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link DpoStream#outRange()}.
    */
   public DpoStream dpoOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("DPO openAndFill", "inReal", inReal);
      requireHistory("DPO openAndFill", inReal.length);
      int guardOutLen = openFillCount("DPO openAndFill", inReal.length, dpoLookback(optInTimePeriod));
      requireLength("DPO openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("DPO openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return dpoOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
