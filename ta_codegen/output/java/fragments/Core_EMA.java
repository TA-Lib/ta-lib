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
 *  080926 MF,CC Explicit no-smoothing copy at a period of 1.
 *  081026 MF,CC Fold the internal variant into EMA (issue #183).
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC Fix #690. Faster: each output from the one two bars back.
 *  123026 MF,CC Faster in TypeScript: the same doubles without an emulated fma.
 */

/* Using ema_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

   /**
    * Number of leading input bars {@link Core#ema} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    * <p>This function is recursive, so the result also includes this
    * {@code Core}'s unstable-period setting — which is why it is an instance
    * method.
    *
    * @param optInTimePeriod Number of bars in the average; sets smoothing k =
    *        2/(period+1) (default 30; range 1..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int emaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 + this.unstableCount(FuncUnstId.EMA.ordinal(), ((optInTimePeriod > 1) ? (10 * optInTimePeriod + 1) / 2 : 0), ((optInTimePeriod > 1) ? (19 * optInTimePeriod + 1) / 2 : 0)) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ema}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the average; sets smoothing k =
    *        2/(period+1) (default 30; range 1..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int emaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( emaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode emaImpl( int startIdx,
                    int endIdx,
                    double inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double prevMA;
      double emaBeta2;
      double backMA;
      double emaK;
      double held;
      double emaBackK;
      double emaBeta;
      double tempReal;
      double tempK;
      int i;
      int today;
      int outIdx;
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
      lookbackTotal = emaLookback(optInTimePeriod);
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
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
         outIdx = 0;
         today = startIdx;
         while( today <= endIdx ) {
            outReal[outIdx++] = inReal[today++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevMA = inReal[0];
         today = 1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      backMA = emaBeta * 0.0;
      while( today < startIdx ) {
         tempReal = inReal[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = inReal[today + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         today += 2;
      }
      /* An even count ends at startIdx: the loop below takes that bar. */
      outIdx = 0;
      if( today > startIdx ) {
         outReal[outIdx++] = prevMA;
      }
      while( today < endIdx ) {
         tempReal = inReal[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = inReal[today + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         outReal[outIdx] = backMA;
         outReal[outIdx + 1] = prevMA;
         outIdx += 2;
         today += 2;
      }
      if( today <= endIdx ) {
         tempK = emaK * inReal[today];
         outReal[outIdx++] = Math.fma(emaBeta2, backMA, held + tempK);
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode emaImpl( int startIdx,
                    int endIdx,
                    float inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double prevMA;
      double emaBeta2;
      double backMA;
      double emaK;
      double held;
      double emaBackK;
      double emaBeta;
      double tempReal;
      double tempK;
      int i;
      int today;
      int outIdx;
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
      lookbackTotal = emaLookback(optInTimePeriod);
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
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
         outIdx = 0;
         today = startIdx;
         while( today <= endIdx ) {
            outReal[outIdx++] = (double)inReal[today++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevMA = (double)inReal[0];
         today = 1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += (double)inReal[today++];
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      backMA = emaBeta * 0.0;
      while( today < startIdx ) {
         tempReal = (double)inReal[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = (double)inReal[today + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         today += 2;
      }
      outIdx = 0;
      if( today > startIdx ) {
         outReal[outIdx++] = prevMA;
      }
      while( today < endIdx ) {
         tempReal = (double)inReal[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = (double)inReal[today + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         outReal[outIdx] = backMA;
         outReal[outIdx + 1] = prevMA;
         outIdx += 2;
         today += 2;
      }
      if( today <= endIdx ) {
         tempK = emaK * (double)inReal[today];
         outReal[outIdx++] = Math.fma(emaBeta2, backMA, held + tempK);
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Exponential moving average that weights recent prices more heavily via a
    * recursive smoothing factor. A core building block seeding or composing
    * many other indicators. Reacts faster than SMA; price above/below EMA
    * suggests up/down trend.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ema">ta-lib.org/functions/ema</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input. Allowed since 0.6.5 (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#emaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal price/data series to smooth.
    * @param optInTimePeriod Number of bars in the average; sets smoothing k =
    *        2/(period+1) (default 30; range 1..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal the exponential moving average. Must hold at least
    *        {@code endIdx - max(startIdx, emaLookback(...)) + 1} values, and never be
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
    * @see Core#dema
    * @see Core#tema
    * @see Core#ma
    * @see Core#macd
    * @see Core#t3
    */
   public OutRange ema( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("EMA", startIdx, endIdx);
      int guardStart = clampedStart("EMA", startIdx, emaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("EMA", "inReal", inReal, guardInLen);
      requireLength("EMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = emaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("EMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Exponential moving average that weights recent prices more heavily via a
    * recursive smoothing factor. A core building block seeding or composing
    * many other indicators. Reacts faster than SMA; price above/below EMA
    * suggests up/down trend.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ema">ta-lib.org/functions/ema</a>.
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
    * {@link Core#emaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal price/data series to smooth.
    * @param optInTimePeriod Number of bars in the average; sets smoothing k =
    *        2/(period+1) (default 30; range 1..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal the exponential moving average. Must hold at least
    *        {@code endIdx - max(startIdx, emaLookback(...)) + 1} values, and never be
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
    * @see Core#dema
    * @see Core#tema
    * @see Core#ma
    * @see Core#macd
    * @see Core#t3
    */
   public OutRange ema( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("EMA", startIdx, endIdx);
      int guardStart = clampedStart("EMA", startIdx, emaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("EMA", "inReal", inReal, guardInLen);
      requireLength("EMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = emaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("EMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live EMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ema} over the same series.
    * Open with {@link Core#emaOpen}; there is no close — the handle is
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
   public static final class EmaStream {
      private int outRangeBegIdx;
      private double emaBeta2;
      private double emaK;
      private double held;
      private double cur_outReal;
      private double backMA;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;

      private EmaStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ema} reports over the same bars: the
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
            throw failure("EMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private EmaStream( EmaStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.emaBeta2 = other.emaBeta2;
         this.backMA = other.backMA;
         this.emaK = other.emaK;
         this.held = other.held;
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
               throw failure("EMA update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("EMA update", "inReal");
            Core.emaRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("EMA update", "inReal");
         Core.emaStepImpl(this, inReal);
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
            throw nonFiniteBar("EMA peek", "inReal");
         EmaStream sp = this;
         double tempReal;
         double tempK;
         double newMA;
         double backMA = sp.backMA;
         double cur_outReal;
         double held = sp.held;
         tempReal = inReal;
         tempK = sp.emaK * tempReal;
         newMA = held + tempK;
         newMA = Math.fma(sp.emaBeta2, backMA, newMA);
         cur_outReal = newMA;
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
      public EmaStream clone() {
         return new EmaStream(this);
      }
   }
   private static void emaStepImpl( EmaStream sp, double inReal )
   {
      double tempReal;
      double tempK;
      double newMA;
      tempReal = inReal;
      tempK = sp.emaK * tempReal;
      newMA = sp.held + tempK;
      sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
      newMA = Math.fma(sp.emaBeta2, sp.backMA, newMA);
      sp.backMA = sp.cur_outReal;
      sp.cur_outReal = newMA;
   }
   private static void emaRareStepImpl( EmaStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode emaOpenImpl( EmaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double prevMA;
      double emaBeta2;
      double backMA;
      double emaK;
      double held;
      double emaBackK;
      double emaBeta;
      double tempReal = 0;
      double tempK = 0;
      double newMA = 0;
      int i = 0;
      int today;
      int outIdx;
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
         int fillLb = emaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.emaBeta2 = 0.0;
         sp.backMA = 0.0;
         sp.emaK = 0.0;
         sp.held = 0.0;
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
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = emaLookback(optInTimePeriod);
      /* After the lookback call: a double live across a call is saved and
       * restored around every fma call of the loops below, one more instruction
       * per bar.
       *
       * The EMA taken two bars back: beta^2 times the output before last, plus
       * the last two inputs at weights emaBackK and emaK. Split 1 - beta^2 as
       * rounded between them, one to beta: a flat input shows a sum that is off 1,
       * and an input that alternates in sign a ratio that is off beta, many times
       * over.
       *
       * Keep tempK in a statement of its own: inside the sum it is one more fused
       * operation a bar. Write held ahead of the fused step: where that is a
       * library call, nothing then has to survive it.
       */
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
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
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      /* The first-bar seed does not move with startIdx. */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevMA = inReal[0];
         today = 1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevMA = tempReal / optInTimePeriod;
      }
      /* Makes the first step the one-bar form, emaBeta*prevMA + emaK*x. */
      held = emaBeta * prevMA;
      /* 0, taken from emaBeta: Go hands out registers by what is still in use
       * here, and a plain 0.0 has the paired loop swap its two sums every pass.
       */
      backMA = emaBeta * 0.0;
      while( today <= startIdx ) {
         tempReal = inReal[today++];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
      }
      outReal[0 * outStride] = prevMA;
      outIdx = 1;
      while( today <= endIdx ) {
         tempReal = inReal[today++];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         outReal[outIdx++ * outStride] = prevMA;
      }
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      sp.emaBeta2 = emaBeta2;
      sp.backMA = backMA;
      sp.emaK = emaK;
      sp.held = held;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* emaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   EmaStream emaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      EmaStream sp = new EmaStream();
      RetCode retCode = emaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( sp.left < 0 ) {
         /* With these an ordinary bar returns its input, the sign of a zero included. */
         sp.emaBeta2 = -0.0;
         sp.held = -0.0;
         sp.emaK = 1.0;
         sp.backMA = 0.0;
      }
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("EMA openAndFill", inReal.length, startIdx, emaLookback(optInTimePeriod));
      }
      throw streamFailure("EMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind emaOpen (composition seam). */
   EmaStream emaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      EmaStream sp = new EmaStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = emaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( sp.left < 0 ) {
         /* With these an ordinary bar returns its input, the sign of a zero included. */
         sp.emaBeta2 = -0.0;
         sp.held = -0.0;
         sp.emaK = 1.0;
         sp.backMA = 0.0;
      }
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("EMA open", inReal.length, startIdx, emaLookback(optInTimePeriod));
      }
      throw streamFailure("EMA open", retCode);
   }
   /**
    * Open a live EMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ema} at that bar.
    * <p>The history must hold at least {@code emaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public EmaStream emaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("EMA open", "inReal", inReal);
      requireHistory("EMA open", inReal.length);
      return emaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#emaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ema} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link EmaStream#outRange()}.
    */
   public EmaStream emaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("EMA openAndFill", "inReal", inReal);
      requireHistory("EMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("EMA openAndFill", inReal.length, emaLookback(optInTimePeriod));
      requireLength("EMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("EMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return emaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double emaStepTape( EmaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      if( sp.left < 0 )
         emaRareStepImpl(sp, inReal);
      else
         emaStepImpl(sp, inReal);
      sp.left--;
      return sp.cur_outReal;
   }
   private double emaPeekTape( EmaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      return sp.peek(inReal);
   }
   private int emaTapeDetach( EmaStream sp )
   {
      return 0;
   }
