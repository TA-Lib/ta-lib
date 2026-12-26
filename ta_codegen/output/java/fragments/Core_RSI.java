/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  112400 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  062804 MF    Resolve div by zero bug on limit case.
 *  082326 MF,CC Fix #253. Test the gain+loss total exactly instead of against
 *               the fixed TA_IS_ZERO band, which zeroed the index for any
 *               instrument quoted small enough to fall under it.
 *  090926 MF,CC #410 Scale the Wilder step by a hoisted 1/period and split the
 *               gain/loss without a branch; the loop-carried chain keeps
 *               neither a divide nor a 50/50 mispredict.
 *  092826 MF,CC #466 Drop the period-1 copy-through; the range starts at 2.
 *  093026 MF,CC #480 Answer the neutral 50 instead of 0 when neither a gain nor
 *               a loss has been seen; 0 read as extremely oversold.
 *  111726 MF,CC #573 Compute the gain select ahead of the stores to prevValue and
 *               the carried sums.
 *  120226 MF,CC 50 once the smoothed total decays below the smallest normal
 *               double (#633).
 */

   /**
    * Number of leading input bars {@link Core#rsi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    * <p>This function is recursive, so the result also includes this
    * {@code Core}'s unstable-period setting — which is why it is an instance
    * method.
    *
    * @param optInTimePeriod Lookback for the gain/loss averaging (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int rsiLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod + this.unstableCount(FuncUnstId.RSI.ordinal(), ((optInTimePeriod > 1) ? 10 * optInTimePeriod : 0), ((optInTimePeriod > 1) ? 19 * optInTimePeriod : 0)) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#rsi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Lookback for the gain/loss averaging (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int rsiDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( rsiLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode rsiImpl( int startIdx,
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
      int i;
      double gainDelta;
      double invPeriod;
      double prevGain;
      double prevLoss;
      double prevValue;
      double tempValue1;
      double tempValue2;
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
      /* The following algorithm is base on the original
       * work from Wilder's and shall represent the
       * original idea behind the classic RSI.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      /* Adjust startIdx to account for the lookback period. */
      lookbackTotal = (int)rsiLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      /* Index into the output. */
      invPeriod = 1.0 / (double)optInTimePeriod;
      /* Accumulate Wilder's "Average Gain" and "Average Loss"
       * among the initial period.
       */
      today = startIdx - lookbackTotal;
      prevValue = (double)inReal[today];
      prevGain = 0.0;
      prevLoss = 0.0;
      today = today + 1;
      for( i = optInTimePeriod; i > 0; i -= 1 ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevValue = tempValue1;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
      }
      /* Subsequent prevLoss and prevGain are smoothed
       * using the previous values (Wilder's approach).
       *  1) Multiply the previous by 'period-1'.
       *  2) Add today's gain to one accumulator and today's loss to the other,
       *     both unconditionally: gainDelta - tempValue2 is the exact loss delta
       *     for every finite tempValue2, so no branch on a 50/50 predicate.
       *  3) Scale by 1/'period'.
       * Keep the gain select ahead of every store to the carried state: a stream
       * step that reads a sum back after the select pays a store-to-load round
       * trip per bar.
       */
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      /* Often documentation present the RSI calculation as follow:
       *    RSI = 100 - (100 / 1 + (prevGain/prevLoss))
       *
       * The following is equivalent:
       *    RSI = 100 * (prevGain/(prevGain+prevLoss))
       *
       * The second equation is used here for speed optimization.
       *
       * prevGain+prevLoss is tested against the smallest normal double, never a
       * fixed band: a gain carries the quote unit, so a constant put against it
       * zeroes a healthy oscillator for an instrument quoted below it (issue
       * #253). Not against 0 either: in a flat run both only decay, and on their
       * subnormal floor the quotient is rounding noise.
       *
       * A zero total is 0/0, no gain against no loss, so it answers the neutral
       * 50 (issue #480). Keep it apart from the one-sided cases, which are 0 and
       * 100 and reach the division.
       */
      if( today > startIdx ) {
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            outReal[outIdx] = 100.0 * (prevGain / tempValue1);
            outIdx = outIdx + 1;
         } else {
            outReal[outIdx] = 50.0;
            outIdx = outIdx + 1;
         }
      } else {
         /* Skip the unstable period. Do the processing
          * but do not write it in the output.
          */
         while( today < startIdx ) {
            tempValue1 = (double)inReal[today];
            tempValue2 = tempValue1 - prevValue;
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            today = today + 1;
         }
      }
      /* Unstable period skipped... now continue
       * processing if needed.
       */
      while( today <= endIdx ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevValue = tempValue1;
         prevLoss *= (double)(optInTimePeriod - 1);
         prevGain *= (double)(optInTimePeriod - 1);
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            outReal[outIdx] = 100.0 * (prevGain / tempValue1);
            outIdx = outIdx + 1;
         } else {
            outReal[outIdx] = 50.0;
            outIdx = outIdx + 1;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode rsiImpl( int startIdx,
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
      int i;
      double gainDelta;
      double invPeriod;
      double prevGain;
      double prevLoss;
      double prevValue;
      double tempValue1;
      double tempValue2;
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
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = (int)rsiLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      invPeriod = 1.0 / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      prevValue = (double)inReal[today];
      prevGain = 0.0;
      prevLoss = 0.0;
      today = today + 1;
      for( i = optInTimePeriod; i > 0; i -= 1 ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevValue = tempValue1;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
      }
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      if( today > startIdx ) {
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            outReal[outIdx] = 100.0 * (prevGain / tempValue1);
            outIdx = outIdx + 1;
         } else {
            outReal[outIdx] = 50.0;
            outIdx = outIdx + 1;
         }
      } else {
         while( today < startIdx ) {
            tempValue1 = (double)inReal[today];
            tempValue2 = tempValue1 - prevValue;
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            today = today + 1;
         }
      }
      while( today <= endIdx ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevValue = tempValue1;
         prevLoss *= (double)(optInTimePeriod - 1);
         prevGain *= (double)(optInTimePeriod - 1);
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            outReal[outIdx] = 100.0 * (prevGain / tempValue1);
            outIdx = outIdx + 1;
         } else {
            outReal[outIdx] = 50.0;
            outIdx = outIdx + 1;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Wilder's Relative Strength Index, a momentum oscillator bounded 0-100 from
    * the ratio of average gains to average losses over the period. Used to
    * gauge overbought/oversold conditions. &gt;70 overbought, &lt;30 oversold.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/rsi">ta-lib.org/functions/rsi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>While the input has not changed since the first bar the call reads, there is neither a gain nor a loss and RSI is 0/0: the output is the neutral 50. Up to 0.8.1 it was 0, which read as oversold. Input that has only risen gives 100 and input that has only fallen gives 0.</li>
    * <li>After a move, an unchanged input holds the last value until the two averages decay to rounding residue: about a thousand unchanged bars at period 2, about ten thousand at period 14. The output then drifts and settles on 50. Input that had only risen or only fallen stays at 100 or 0, except at period 2.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#rsiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Price series (typically close)
    * @param optInTimePeriod Lookback for the gain/loss averaging (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal RSI value. Must hold at least
    *        {@code endIdx - max(startIdx, rsiLookback(...)) + 1} values, and never be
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
    * @see Core#cmo
    * @see Core#stochrsi
    */
   public OutRange rsi( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("RSI", startIdx, endIdx);
      int guardStart = clampedStart("RSI", startIdx, rsiLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("RSI", "inReal", inReal, guardInLen);
      requireLength("RSI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = rsiImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("RSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Wilder's Relative Strength Index, a momentum oscillator bounded 0-100 from
    * the ratio of average gains to average losses over the period. Used to
    * gauge overbought/oversold conditions. &gt;70 overbought, &lt;30 oversold.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/rsi">ta-lib.org/functions/rsi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>While the input has not changed since the first bar the call reads, there is neither a gain nor a loss and RSI is 0/0: the output is the neutral 50. Up to 0.8.1 it was 0, which read as oversold. Input that has only risen gives 100 and input that has only fallen gives 0.</li>
    * <li>After a move, an unchanged input holds the last value until the two averages decay to rounding residue: about a thousand unchanged bars at period 2, about ten thousand at period 14. The output then drifts and settles on 50. Input that had only risen or only fallen stays at 100 or 0, except at period 2.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#rsiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Price series (typically close)
    * @param optInTimePeriod Lookback for the gain/loss averaging (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal RSI value. Must hold at least
    *        {@code endIdx - max(startIdx, rsiLookback(...)) + 1} values, and never be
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
    * @see Core#cmo
    * @see Core#stochrsi
    */
   public OutRange rsi( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("RSI", startIdx, endIdx);
      int guardStart = clampedStart("RSI", startIdx, rsiLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("RSI", "inReal", inReal, guardInLen);
      requireLength("RSI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = rsiImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("RSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live RSI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#rsi} over the same series.
    * Open with {@link Core#rsiOpen}; there is no close — the handle is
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
   public static final class RsiStream {
      private int optInTimePeriodLess1High;
      private double invPeriod;
      private double prevGain;
      private double prevLoss;
      private double prevValue;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private RsiStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#rsi} reports over the same bars: the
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
            throw failure("RSI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private RsiStream( RsiStream other ) {
         this.optInTimePeriodLess1High = other.optInTimePeriodLess1High;
         this.invPeriod = other.invPeriod;
         this.prevGain = other.prevGain;
         this.prevLoss = other.prevLoss;
         this.prevValue = other.prevValue;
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
            throw failure("RSI update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("RSI update", "inReal");
         Core.rsiStepImpl(this, inReal);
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
            throw nonFiniteBar("RSI peek", "inReal");
         RsiStream sp = this;
         double gainDelta;
         double tempValue1;
         double tempValue2;
         double cur_outReal;
         double prevGain = sp.prevGain;
         double prevLoss = sp.prevLoss;
         double prevValue = sp.prevValue;
         tempValue1 = (double)inReal;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevLoss *= Double.longBitsToDouble((long)sp.optInTimePeriodLess1High << 32);
         prevGain *= Double.longBitsToDouble((long)sp.optInTimePeriodLess1High << 32);
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= sp.invPeriod;
         prevGain *= sp.invPeriod;
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            cur_outReal = 100.0 * (prevGain / tempValue1);
         } else {
            cur_outReal = 50.0;
         }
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
      public RsiStream clone() {
         return new RsiStream(this);
      }
   }
   private static void rsiStepImpl( RsiStream sp, double inReal )
   {
      double gainDelta;
      double tempValue1;
      double tempValue2;
      tempValue1 = (double)inReal;
      tempValue2 = tempValue1 - sp.prevValue;
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      sp.prevValue = tempValue1;
      sp.prevLoss *= Double.longBitsToDouble((long)sp.optInTimePeriodLess1High << 32);
      sp.prevGain *= Double.longBitsToDouble((long)sp.optInTimePeriodLess1High << 32);
      sp.prevGain += gainDelta;
      sp.prevLoss += gainDelta - tempValue2;
      sp.prevLoss *= sp.invPeriod;
      sp.prevGain *= sp.invPeriod;
      tempValue1 = sp.prevGain + sp.prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 ) {
         sp.cur_outReal = 100.0 * (sp.prevGain / tempValue1);
      } else {
         sp.cur_outReal = 50.0;
      }
   }
   private RetCode rsiOpenImpl( RsiStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int outIdx;
      int today;
      int lookbackTotal;
      int i;
      double gainDelta = 0;
      double invPeriod;
      double prevGain;
      double prevLoss;
      double prevValue;
      double tempValue1 = 0;
      double tempValue2 = 0;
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
      /* The following algorithm is base on the original
       * work from Wilder's and shall represent the
       * original idea behind the classic RSI.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      /* Adjust startIdx to account for the lookback period. */
      lookbackTotal = (int)rsiLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      /* Index into the output. */
      invPeriod = 1.0 / (double)optInTimePeriod;
      /* Accumulate Wilder's "Average Gain" and "Average Loss"
       * among the initial period.
       */
      today = startIdx - lookbackTotal;
      prevValue = (double)inReal[today];
      prevGain = 0.0;
      prevLoss = 0.0;
      today = today + 1;
      for( i = optInTimePeriod; i > 0; i -= 1 ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevValue = tempValue1;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
      }
      /* Subsequent prevLoss and prevGain are smoothed
       * using the previous values (Wilder's approach).
       *  1) Multiply the previous by 'period-1'.
       *  2) Add today's gain to one accumulator and today's loss to the other,
       *     both unconditionally: gainDelta - tempValue2 is the exact loss delta
       *     for every finite tempValue2, so no branch on a 50/50 predicate.
       *  3) Scale by 1/'period'.
       * Keep the gain select ahead of every store to the carried state: a stream
       * step that reads a sum back after the select pays a store-to-load round
       * trip per bar.
       */
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      /* Often documentation present the RSI calculation as follow:
       *    RSI = 100 - (100 / 1 + (prevGain/prevLoss))
       *
       * The following is equivalent:
       *    RSI = 100 * (prevGain/(prevGain+prevLoss))
       *
       * The second equation is used here for speed optimization.
       *
       * prevGain+prevLoss is tested against the smallest normal double, never a
       * fixed band: a gain carries the quote unit, so a constant put against it
       * zeroes a healthy oscillator for an instrument quoted below it (issue
       * #253). Not against 0 either: in a flat run both only decay, and on their
       * subnormal floor the quotient is rounding noise.
       *
       * A zero total is 0/0, no gain against no loss, so it answers the neutral
       * 50 (issue #480). Keep it apart from the one-sided cases, which are 0 and
       * 100 and reach the division.
       */
      if( today > startIdx ) {
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            outReal[outIdx * outStride] = 100.0 * (prevGain / tempValue1);
            outIdx = outIdx + 1;
         } else {
            outReal[outIdx * outStride] = 50.0;
            outIdx = outIdx + 1;
         }
      } else {
         /* Skip the unstable period. Do the processing
          * but do not write it in the output.
          */
         while( today < startIdx ) {
            tempValue1 = (double)inReal[today];
            tempValue2 = tempValue1 - prevValue;
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            today = today + 1;
         }
      }
      /* Unstable period skipped... now continue
       * processing if needed.
       */
      while( today <= endIdx ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevValue = tempValue1;
         prevLoss *= (double)(optInTimePeriod - 1);
         prevGain *= (double)(optInTimePeriod - 1);
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            outReal[outIdx * outStride] = 100.0 * (prevGain / tempValue1);
            outIdx = outIdx + 1;
         } else {
            outReal[outIdx * outStride] = 50.0;
            outIdx = outIdx + 1;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      sp.optInTimePeriodLess1High = (int)(Double.doubleToRawLongBits(optInTimePeriod - 1) >>> 32);
      sp.invPeriod = invPeriod;
      sp.prevGain = prevGain;
      sp.prevLoss = prevLoss;
      sp.prevValue = prevValue;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* rsiOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   RsiStream rsiOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      RsiStream sp = new RsiStream();
      RetCode retCode = rsiOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("RSI openAndFill", inReal.length, startIdx, rsiLookback(optInTimePeriod));
      }
      throw streamFailure("RSI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind rsiOpen (composition seam). */
   RsiStream rsiOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      RsiStream sp = new RsiStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = rsiOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("RSI open", inReal.length, startIdx, rsiLookback(optInTimePeriod));
      }
      throw streamFailure("RSI open", retCode);
   }
   /**
    * Open a live RSI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#rsi} at that bar.
    * <p>The history must hold at least {@code rsiLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public RsiStream rsiOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("RSI open", "inReal", inReal);
      requireHistory("RSI open", inReal.length);
      return rsiOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#rsiOpen} that also fills the output array(s) bit-identically
    * to {@link Core#rsi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link RsiStream#outRange()}.
    */
   public RsiStream rsiOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("RSI openAndFill", "inReal", inReal);
      requireHistory("RSI openAndFill", inReal.length);
      int guardOutLen = openFillCount("RSI openAndFill", inReal.length, rsiLookback(optInTimePeriod));
      requireLength("RSI openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("RSI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return rsiOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
