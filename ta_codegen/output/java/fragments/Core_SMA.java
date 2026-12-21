/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  121426 MF,CC Fix #690. Faster: one add per bar; batch takes the divide
 *               off the loop with an exactly rounded quotient.
 *  121526 MF,CC Stream alternate reads the leaving value at its step (#690).
 *  121526 MF,CC Re-sum the window every 4096 outputs, doubled while under
 *               32 periods: the running total kept the rounding of values
 *               long gone.
 */

/* Using sma_ALT1 for TA_ALT={BATCH,JAVA} */

   /**
    * Number of leading input bars {@link Core#sma} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the averaging window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int smaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#sma}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the averaging window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int smaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( smaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode smaImpl( int startIdx,
                    int endIdx,
                    double inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double periodTotal;
      double trailingValue;
      double quotient;
      double remainder;
      double invPeriod;
      double negPeriod;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int i;
      int j;
      int runEndIdx;
      int resumInterval;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = (int)(optInTimePeriod - 1);
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* The running total below is not a bit copy of the input at period 1. */
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outNBElement.value = endIdx - startIdx + 1;
         i = startIdx;
         for( outIdx = 0; outIdx < outNBElement.value; outIdx += 1 ) {
            outReal[outIdx] = inReal[i++];
         }
         return RetCode.SUCCESS ;
      }
      /* A divide per bar caps the loop. quotient + remainder*invPeriod is the
       * correctly rounded periodTotal/optInTimePeriod for every finite nonzero
       * total, and the total is never -0.0: it starts at +0.0. TS and Go keep
       * the divide: TS's fma is software, and Go's tests the CPU at every call
       * (GOAMD64=v1) and spills the loop's state around its fallback.
       */
      invPeriod = 1.0 / (double)optInTimePeriod;
      negPeriod = -((double)optInTimePeriod);
      resumInterval = 4096;
      while( resumInterval < 32 * (int)optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      i = trailingIdx;
      while( i <= startIdx ) {
         periodTotal += (double)inReal[i];
         i += 1;
      }
      /* Read each leaving value before the store: at outReal == inReal it can
       * be the same slot.
       */
      trailingValue = inReal[trailingIdx];
      trailingIdx += 1;
      outIdx = 0;
      quotient = periodTotal * invPeriod;
      remainder = Math.fma(negPeriod, quotient, periodTotal);
      outReal[outIdx] = Math.fma(remainder, invPeriod, quotient);
      outIdx += 1;
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         trailingIdx = i - lookbackTotal;
         while( i <= runEndIdx ) {
            /* One parenthesised step: an add then a subtract on the total would
             * be two dependent operations per bar.
             */
            periodTotal += (double)inReal[i] - trailingValue;
            i += 1;
            trailingValue = inReal[trailingIdx];
            trailingIdx += 1;
            quotient = periodTotal * invPeriod;
            remainder = Math.fma(negPeriod, quotient, periodTotal);
            outReal[outIdx] = Math.fma(remainder, invPeriod, quotient);
            outIdx += 1;
         }
         /* Every resumInterval outputs, re-sum the previous window and step
          * from it: the running total keeps the rounding of values long gone,
          * which grows the relative error when prices fall. The stream re-sums
          * on the same bars in the same order, so both give the same bits: keep
          * every body's re-sum identical. The oldest bar comes from
          * trailingValue, since at outReal == inReal its slot is overwritten.
          */
         if( i <= endIdx ) {
            t0 = trailingValue;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - lookbackTotal;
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
            for( j = (int)(optInTimePeriod & 3); j > 0; j -= 1 ) {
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
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode smaImpl( int startIdx,
                    int endIdx,
                    float inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double periodTotal;
      double trailingValue;
      double quotient;
      double remainder;
      double invPeriod;
      double negPeriod;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int i;
      int j;
      int runEndIdx;
      int resumInterval;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = (int)(optInTimePeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outNBElement.value = endIdx - startIdx + 1;
         i = startIdx;
         for( outIdx = 0; outIdx < outNBElement.value; outIdx += 1 ) {
            outReal[outIdx] = (double)inReal[i++];
         }
         return RetCode.SUCCESS ;
      }
      invPeriod = 1.0 / (double)optInTimePeriod;
      negPeriod = -((double)optInTimePeriod);
      resumInterval = 4096;
      while( resumInterval < 32 * (int)optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      i = trailingIdx;
      while( i <= startIdx ) {
         periodTotal += (double)inReal[i];
         i += 1;
      }
      trailingValue = (double)inReal[trailingIdx];
      trailingIdx += 1;
      outIdx = 0;
      quotient = periodTotal * invPeriod;
      remainder = Math.fma(negPeriod, quotient, periodTotal);
      outReal[outIdx] = Math.fma(remainder, invPeriod, quotient);
      outIdx += 1;
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         trailingIdx = i - lookbackTotal;
         while( i <= runEndIdx ) {
            periodTotal += (double)inReal[i] - trailingValue;
            i += 1;
            trailingValue = (double)inReal[trailingIdx];
            trailingIdx += 1;
            quotient = periodTotal * invPeriod;
            remainder = Math.fma(negPeriod, quotient, periodTotal);
            outReal[outIdx] = Math.fma(remainder, invPeriod, quotient);
            outIdx += 1;
         }
         if( i <= endIdx ) {
            t0 = trailingValue;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - lookbackTotal;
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
            for( j = (int)(optInTimePeriod & 3); j > 0; j -= 1 ) {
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
    * Simple Moving Average: the unweighted arithmetic mean of the last N input
    * values. Used to smooth a series.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/sma">ta-lib.org/functions/sma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input. Allowed since 0.6.5 (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#smaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series to average.
    * @param optInTimePeriod Number of bars in the averaging window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Simple moving average of the input. Must hold at least
    *        {@code endIdx - max(startIdx, smaLookback(...)) + 1} values, and never be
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
    * @see Core#ema
    * @see Core#wma
    * @see Core#ma
    * @see Core#dema
    * @see Core#tema
    */
   public OutRange sma( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("SMA", startIdx, endIdx);
      int guardStart = clampedStart("SMA", startIdx, smaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("SMA", "inReal", inReal, guardInLen);
      requireLength("SMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = smaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("SMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Simple Moving Average: the unweighted arithmetic mean of the last N input
    * values. Used to smooth a series.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/sma">ta-lib.org/functions/sma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input. Allowed since 0.6.5 (issues #48/#59).</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#smaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series to average.
    * @param optInTimePeriod Number of bars in the averaging window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Simple moving average of the input. Must hold at least
    *        {@code endIdx - max(startIdx, smaLookback(...)) + 1} values, and never be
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
    * @see Core#ema
    * @see Core#wma
    * @see Core#ma
    * @see Core#dema
    * @see Core#tema
    */
   public OutRange sma( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("SMA", startIdx, endIdx);
      int guardStart = clampedStart("SMA", startIdx, smaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("SMA", "inReal", inReal, guardInLen);
      requireLength("SMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = smaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("SMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using sma_ALT2 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live SMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#sma} over the same series.
    * Open with {@link Core#smaOpen}; there is no close — the handle is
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
   public static final class SmaStream {
      private Core core;
      private int optInTimePeriod;
      private double periodTotal;
      private int lookbackTotal;
      private int resumIntervalMask;
      private int advancedCount;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private SmaStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#sma} reports over the same bars: the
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
            throw failure("SMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private SmaStream( SmaStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.periodTotal = other.periodTotal;
         this.lookbackTotal = other.lookbackTotal;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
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
            core.smaStepImpl(this, inReal);
            this.outRangeCount++;
         } else {
            updateEvent(inReal);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( this.optInTimePeriod != 1 ) {
            if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 )
               this.periodTotal = smaRefresh(this);
            int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
            if( next < nextEvent )
               nextEvent = next;
         }
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inReal ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("SMA update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("SMA update", "inReal");
         core.smaStepImpl(this, inReal);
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
            throw nonFiniteBar("SMA peek", "inReal");
         SmaStream sp = this;
         double sum;
         double cur_outReal;
         double periodTotal = sp.periodTotal;
         if( sp.optInTimePeriod == 1 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         sum = periodTotal + ((double)inReal - (double)sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
         cur_outReal = sum / (double)sp.optInTimePeriod;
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
      public SmaStream clone() {
         return new SmaStream(this);
      }
   }
   private static double smaRefresh( SmaStream sp )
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
      t3 = (double)sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         tempReal = t0 + (double)sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private void smaStepImpl( SmaStream sp, double inReal )
   {
      double sum;
      int ringPosL_trailingIdx;
      int ringCapL_trailingIdx;
      if( sp.optInTimePeriod == 1 ) {
         sp.cur_outReal = inReal;
         return ;
      }
      sum = sp.periodTotal + ((double)inReal - (double)sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
      sp.periodTotal = sum;
      sp.cur_outReal = sum / (double)sp.optInTimePeriod;
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private RetCode smaOpenImpl( SmaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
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
      int resumInterval;
      int barsUntilResum;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 ) {
         int fillLb = smaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.optInTimePeriod = optInTimePeriod;
         sp.periodTotal = 0.0;
         sp.lookbackTotal = 0;
         sp.resumIntervalMask = 0;
         sp.advancedCount = 0;
         sp.ringPos_trailingIdx = 0;
         sp.ringCap_trailingIdx = 0;
         sp.ring_trailingIdx_inReal = new double[1];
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
      lookbackTotal = (int)(optInTimePeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      periodTotal = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      i = trailingIdx;
      while( i <= startIdx ) {
         periodTotal += (double)inReal[i];
         i += 1;
      }
      outIdx = 0;
      outReal[outIdx * outStride] = periodTotal / (double)optInTimePeriod;
      outIdx += 1;
      barsUntilResum = resumInterval;
      /* A stream never runs in place: read the leaving value at its step. The
       * re-sum reads only bars before i, which the ring of leaving values
       * already holds: a window that includes i costs the stream a second ring.
       */
      while( i <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = (double)inReal[trailingIdx];
            for( j = i - lookbackTotal; j < i; j += 1 ) {
               tempReal = t0 + (double)inReal[j];
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            periodTotal = t0 + t1 + (t2 + t3);
         }
         sum = periodTotal + ((double)inReal[i] - (double)inReal[trailingIdx]);
         periodTotal = sum;
         i += 1;
         trailingIdx += 1;
         outReal[outIdx * outStride] = sum / (double)optInTimePeriod;
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingIdx = i - trailingIdx;
      if( cap_trailingIdx < 1 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingIdx < (int)(lookbackTotal) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inReal = new double[allocN_trailingIdx];
      System.arraycopy(inReal, historyLen - cap_trailingIdx, capRing_trailingIdx_inReal, 0, cap_trailingIdx);
      sp.optInTimePeriod = optInTimePeriod;
      sp.periodTotal = periodTotal;
      sp.lookbackTotal = lookbackTotal;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* smaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   SmaStream smaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      SmaStream sp = new SmaStream(this);
      RetCode retCode = smaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("SMA openAndFill", inReal.length, startIdx, smaLookback(optInTimePeriod));
      }
      throw streamFailure("SMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind smaOpen (composition seam). */
   SmaStream smaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      SmaStream sp = new SmaStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = smaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("SMA open", inReal.length, startIdx, smaLookback(optInTimePeriod));
      }
      throw streamFailure("SMA open", retCode);
   }
   /**
    * Open a live SMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#sma} at that bar.
    * <p>The history must hold at least {@code smaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public SmaStream smaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("SMA open", "inReal", inReal);
      requireHistory("SMA open", inReal.length);
      return smaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#smaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#sma} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link SmaStream#outRange()}.
    */
   public SmaStream smaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("SMA openAndFill", "inReal", inReal);
      requireHistory("SMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("SMA openAndFill", inReal.length, smaLookback(optInTimePeriod));
      requireLength("SMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("SMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return smaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double smaStepTape( SmaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      double sum;
      sum = sp.periodTotal + ((double)inReal - (double)tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask]);
      sp.periodTotal = sum;
      sp.cur_outReal = sum / (double)sp.optInTimePeriod;
      sp.outRangeCount++;
      return sp.cur_outReal;
   }
   private static int smaTapeEvent( SmaStream sp, double[] tape, int tapeBase, int tapeMask )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      if( ((sp.outRangeCount - sp.advancedCount) & sp.resumIntervalMask) == 0 ) {
         t0 = 0.0;
         t1 = 0.0;
         t2 = 0.0;
         t3 = (double)tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
         for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
            tempReal = t0 + (double)tape[(tapeBase - j) & tapeMask];
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sp.periodTotal = t0 + t1 + (t2 + t3);
      }
      int next = sp.outRangeCount + 1;
      return (sp.advancedCount - next) & sp.resumIntervalMask;
   }
   private double smaPeekTape( SmaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      double sum;
      double cur_outReal;
      double periodTotal = sp.periodTotal;
      sum = periodTotal + ((double)inReal - (double)tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask]);
      cur_outReal = sum / (double)sp.optInTimePeriod;
      return cur_outReal;
   }
   private int smaTapeDetach( SmaStream sp )
   {
      int reach = 0;
      sp.ring_trailingIdx_inReal = new double[0];
      if( sp.ringCap_trailingIdx > reach ) {
         reach = sp.ringCap_trailingIdx;
      }
      return reach;
   }
