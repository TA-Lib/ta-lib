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
 *  010102 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070526 MF,CC  Speed optimization: compute both EMA in a single
 *                lockstep pass (bit-exact, no temporary buffers).
 *  080926 MF,CC  Explicit no-smoothing copy at a period of 1.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

   /**
    * Number of leading input bars {@link Core#dema} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Smoothing period for both EMA passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int demaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      /* Get lookback for one EMA.
       * Multiply by two (because double smoothing).
       */
      return emaLookback(optInTimePeriod) * 2 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#dema}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Smoothing period for both EMA passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int demaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( demaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode demaImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double prevEMA1;
      double prevEMA2;
      double tempReal;
      double optInK_1;
      double emaBeta;
      int i;
      int today;
      int outIdx;
      int lookbackEMA;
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
      /* For an explanation of this function, please read
       *
       * Stocks & Commodities V. 12:1 (11-19):
       *   Smoothing Data With Faster Moving Averages
       * Stocks & Commodities V. 12:2 (72-80):
       *   Smoothing Data With Less Lag
       *
       * Both magazine articles written by Patrick G. Mulloy
       *
       * Essentially, a DEMA of time serie 't' is:
       *   EMA2 = EMA(EMA(t,period),period)
       *   DEMA = 2*EMA(t,period)- EMA2
       *
       * DEMA offers a moving average with less lags then the
       * traditional EMA.
       *
       * Do not confuse a DEMA with the EMA2. Both are called
       * "Double EMA" in the litterature, but EMA2 is a simple
       * EMA of an EMA, while DEMA is a compostie of a single
       * EMA with EMA2.
       *
       * TEMA is very similar (and from the same author).
       */
      /* Will change only on success. */
      outNBElement.value = 0;
      outBegIdx.value = 0;
      /* Adjust startIdx to account for the lookback period. */
      lookbackEMA = emaLookback(optInTimePeriod);
      lookbackTotal = lookbackEMA * 2;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      /* No smoothing at period of 1: the output is a copy of the input
       * (same convention as TA_MA for every MAType). Explicit and separate
       * from TA_EMA's own copy because the two EMA below are inlined here,
       * not delegated -- at period 1 they run at a k of 1.0 and a beta of
       * 0.0, which does not keep the sign of a -0.0 input. The unstable
       * period still delays the first output, and at twice EMA's rate: TA_MA
       * reports lookback 0 at period 1, so the two disagree on alignment when
       * it is non-zero.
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
      /* Both EMA are computed in a single lockstep pass: each new
       * EMA1 value is immediately fed into EMA2. No temporary
       * buffers are needed.
       *
       * The arithmetic order below is the bit-exactness contract
       * (do not reorder or fuse operations):
       *  - EMA recursion: k*x + beta*prev. Each pair must sum to
       *    exactly 1.0, or a flat input drifts off its level.
       *  - Each EMA's default seed is the sum of its first 'period'
       *    inputs, accumulated from 0.0 in input order (0.0+x is
       *    not x for x=-0.0), divided by the period.
       *
       * In-place (inReal == outReal) is supported: outReal[outIdx]
       * is written only after inReal[startIdx+outIdx] was read.
       */
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      /* The first-bar seed does not move with startIdx: EMA1 starts on
       * inReal[0], EMA2 on the first EMA1 value of the call.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA1 = inReal[0];
         today = 1;
         while( today <= startIdx - lookbackEMA ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         }
         prevEMA2 = prevEMA1;
      } else {
         /* Seed EMA1 with a simple average of the first
          * 'period' price bars.
          */
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevEMA1 = tempReal / optInTimePeriod;
         /* Advance EMA1 alone through its unstable period, up to
          * the bar where EMA2 seeding begins.
          */
         while( today <= startIdx - lookbackEMA ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         }
         /* Seed EMA2 with a simple average of the first 'period'
          * EMA1 values, accumulated as EMA1 produces them.
          */
         tempReal = 0.0;
         tempReal += prevEMA1;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
            tempReal += prevEMA1;
         }
         prevEMA2 = tempReal / optInTimePeriod;
      }
      /* Advance both EMA in lockstep through the unstable period
       * of EMA2, up to the first output bar.
       */
      while( today <= startIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, optInK_1 * prevEMA1);
      }
      /* Stable zone: keep advancing both EMA in lockstep and
       * write the DEMA into the output.
       */
      outReal[0] = 2.0 * prevEMA1 - prevEMA2;
      outIdx = 1;
      while( today <= endIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, optInK_1 * prevEMA1);
         outReal[outIdx++] = 2.0 * prevEMA1 - prevEMA2;
      }
      /* Succeed. Indicate where the output starts relative to
       * the caller input.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode demaImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double prevEMA1;
      double prevEMA2;
      double tempReal;
      double optInK_1;
      double emaBeta;
      int i;
      int today;
      int outIdx;
      int lookbackEMA;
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
      outNBElement.value = 0;
      outBegIdx.value = 0;
      lookbackEMA = emaLookback(optInTimePeriod);
      lookbackTotal = lookbackEMA * 2;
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
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA1 = (double)inReal[0];
         today = 1;
         while( today <= startIdx - lookbackEMA ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * (double)inReal[today++]);
         }
         prevEMA2 = prevEMA1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += (double)inReal[today++];
         }
         prevEMA1 = tempReal / optInTimePeriod;
         while( today <= startIdx - lookbackEMA ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * (double)inReal[today++]);
         }
         tempReal = 0.0;
         tempReal += prevEMA1;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * (double)inReal[today++]);
            tempReal += prevEMA1;
         }
         prevEMA2 = tempReal / optInTimePeriod;
      }
      while( today <= startIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * (double)inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, optInK_1 * prevEMA1);
      }
      outReal[0] = 2.0 * prevEMA1 - prevEMA2;
      outIdx = 1;
      while( today <= endIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * (double)inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, optInK_1 * prevEMA1);
         outReal[outIdx++] = 2.0 * prevEMA1 - prevEMA2;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Double Exponential Moving Average: an EMA combined with an EMA-of-EMA to
    * reduce lag versus a plain EMA. Overlap Studies overlay on price.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dema">ta-lib.org/functions/dema</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input. Allowed since 0.6.5 (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#demaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series (typically price)
    * @param optInTimePeriod Smoothing period for both EMA passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal DEMA line. Must hold at least
    *        {@code endIdx - max(startIdx, demaLookback(...)) + 1} values, and never be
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
    * @see Core#tema
    * @see Core#ma
    */
   public OutRange dema( int startIdx,
                         int endIdx,
                         double inReal[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("DEMA", startIdx, endIdx);
      int guardStart = clampedStart("DEMA", startIdx, demaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DEMA", "inReal", inReal, guardInLen);
      requireLength("DEMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = demaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DEMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Double Exponential Moving Average: an EMA combined with an EMA-of-EMA to
    * reduce lag versus a plain EMA. Overlap Studies overlay on price.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dema">ta-lib.org/functions/dema</a>.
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
    * {@link Core#demaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series (typically price)
    * @param optInTimePeriod Smoothing period for both EMA passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal DEMA line. Must hold at least
    *        {@code endIdx - max(startIdx, demaLookback(...)) + 1} values, and never be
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
    * @see Core#tema
    * @see Core#ma
    */
   public OutRange dema( int startIdx,
                         int endIdx,
                         float inReal[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("DEMA", startIdx, endIdx);
      int guardStart = clampedStart("DEMA", startIdx, demaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DEMA", "inReal", inReal, guardInLen);
      requireLength("DEMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = demaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DEMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live DEMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#dema} over the same series.
    * Open with {@link Core#demaOpen}; there is no close — the handle is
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
   public static final class DemaStream {
      private double prevEMA2;
      private double optInK_1;
      private double emaBeta;
      private double cur_outReal;
      private double prevEMA1;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private int outRangeBegIdx;

      private DemaStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#dema} reports over the same bars: the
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
            throw failure("DEMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private DemaStream( DemaStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.prevEMA1 = other.prevEMA1;
         this.prevEMA2 = other.prevEMA2;
         this.optInK_1 = other.optInK_1;
         this.emaBeta = other.emaBeta;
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
               throw failure("DEMA update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("DEMA update", "inReal");
            Core.demaRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("DEMA update", "inReal");
         Core.demaStepImpl(this, inReal);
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
            throw nonFiniteBar("DEMA peek", "inReal");
         DemaStream sp = this;
         double cur_outReal;
         double prevEMA1 = sp.prevEMA1;
         double prevEMA2 = sp.prevEMA2;
         if( sp.left < 0 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         prevEMA1 = Math.fma(sp.emaBeta, prevEMA1, sp.optInK_1 * inReal);
         prevEMA2 = Math.fma(sp.emaBeta, prevEMA2, sp.optInK_1 * prevEMA1);
         cur_outReal = 2.0 * prevEMA1 - prevEMA2;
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
      public DemaStream clone() {
         return new DemaStream(this);
      }
   }
   private static void demaStepImpl( DemaStream sp, double inReal )
   {
      sp.prevEMA1 = Math.fma(sp.emaBeta, sp.prevEMA1, sp.optInK_1 * inReal);
      sp.prevEMA2 = Math.fma(sp.emaBeta, sp.prevEMA2, sp.optInK_1 * sp.prevEMA1);
      sp.cur_outReal = 2.0 * sp.prevEMA1 - sp.prevEMA2;
   }
   private static void demaRareStepImpl( DemaStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode demaOpenImpl( DemaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double prevEMA1;
      double prevEMA2;
      double tempReal = 0;
      double optInK_1;
      double emaBeta;
      int i = 0;
      int today;
      int outIdx;
      int lookbackEMA;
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
         int fillLb = demaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.prevEMA1 = 0.0;
         sp.prevEMA2 = 0.0;
         sp.optInK_1 = 0.0;
         sp.emaBeta = 0.0;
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
      /* For an explanation of this function, please read
       *
       * Stocks & Commodities V. 12:1 (11-19):
       *   Smoothing Data With Faster Moving Averages
       * Stocks & Commodities V. 12:2 (72-80):
       *   Smoothing Data With Less Lag
       *
       * Both magazine articles written by Patrick G. Mulloy
       *
       * Essentially, a DEMA of time serie 't' is:
       *   EMA2 = EMA(EMA(t,period),period)
       *   DEMA = 2*EMA(t,period)- EMA2
       *
       * DEMA offers a moving average with less lags then the
       * traditional EMA.
       *
       * Do not confuse a DEMA with the EMA2. Both are called
       * "Double EMA" in the litterature, but EMA2 is a simple
       * EMA of an EMA, while DEMA is a compostie of a single
       * EMA with EMA2.
       *
       * TEMA is very similar (and from the same author).
       */
      /* Will change only on success. */
      outNBElement.value = 0;
      outBegIdx.value = 0;
      /* Adjust startIdx to account for the lookback period. */
      lookbackEMA = emaLookback(optInTimePeriod);
      lookbackTotal = lookbackEMA * 2;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Both EMA are computed in a single lockstep pass: each new
       * EMA1 value is immediately fed into EMA2. No temporary
       * buffers are needed.
       *
       * The arithmetic order below is the bit-exactness contract
       * (do not reorder or fuse operations):
       *  - EMA recursion: k*x + beta*prev. Each pair must sum to
       *    exactly 1.0, or a flat input drifts off its level.
       *  - Each EMA's default seed is the sum of its first 'period'
       *    inputs, accumulated from 0.0 in input order (0.0+x is
       *    not x for x=-0.0), divided by the period.
       *
       * In-place (inReal == outReal) is supported: outReal[outIdx]
       * is written only after inReal[startIdx+outIdx] was read.
       */
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      /* The first-bar seed does not move with startIdx: EMA1 starts on
       * inReal[0], EMA2 on the first EMA1 value of the call.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA1 = inReal[0];
         today = 1;
         while( today <= startIdx - lookbackEMA ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         }
         prevEMA2 = prevEMA1;
      } else {
         /* Seed EMA1 with a simple average of the first
          * 'period' price bars.
          */
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevEMA1 = tempReal / optInTimePeriod;
         /* Advance EMA1 alone through its unstable period, up to
          * the bar where EMA2 seeding begins.
          */
         while( today <= startIdx - lookbackEMA ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         }
         /* Seed EMA2 with a simple average of the first 'period'
          * EMA1 values, accumulated as EMA1 produces them.
          */
         tempReal = 0.0;
         tempReal += prevEMA1;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
            tempReal += prevEMA1;
         }
         prevEMA2 = tempReal / optInTimePeriod;
      }
      /* Advance both EMA in lockstep through the unstable period
       * of EMA2, up to the first output bar.
       */
      while( today <= startIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, optInK_1 * prevEMA1);
      }
      /* Stable zone: keep advancing both EMA in lockstep and
       * write the DEMA into the output.
       */
      outReal[0 * outStride] = 2.0 * prevEMA1 - prevEMA2;
      outIdx = 1;
      while( today <= endIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, optInK_1 * inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, optInK_1 * prevEMA1);
         outReal[outIdx++ * outStride] = 2.0 * prevEMA1 - prevEMA2;
      }
      /* Succeed. Indicate where the output starts relative to
       * the caller input.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      sp.prevEMA1 = prevEMA1;
      sp.prevEMA2 = prevEMA2;
      sp.optInK_1 = optInK_1;
      sp.emaBeta = emaBeta;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* demaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   DemaStream demaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      DemaStream sp = new DemaStream();
      RetCode retCode = demaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DEMA openAndFill", inReal.length, startIdx, demaLookback(optInTimePeriod));
      }
      throw streamFailure("DEMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind demaOpen (composition seam). */
   DemaStream demaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      DemaStream sp = new DemaStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = demaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DEMA open", inReal.length, startIdx, demaLookback(optInTimePeriod));
      }
      throw streamFailure("DEMA open", retCode);
   }
   /**
    * Open a live DEMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#dema} at that bar.
    * <p>The history must hold at least {@code demaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public DemaStream demaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("DEMA open", "inReal", inReal);
      requireHistory("DEMA open", inReal.length);
      return demaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#demaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#dema} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link DemaStream#outRange()}.
    */
   public DemaStream demaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("DEMA openAndFill", "inReal", inReal);
      requireHistory("DEMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("DEMA openAndFill", inReal.length, demaLookback(optInTimePeriod));
      requireLength("DEMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("DEMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return demaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double demaStepTape( DemaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      if( sp.left < 0 )
         demaRareStepImpl(sp, inReal);
      else
         demaStepImpl(sp, inReal);
      sp.left--;
      return sp.cur_outReal;
   }
   private double demaPeekTape( DemaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      return sp.peek(inReal);
   }
   private int demaTapeDetach( DemaStream sp )
   {
      return 0;
   }
