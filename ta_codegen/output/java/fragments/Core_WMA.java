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
 *  082426 MF,CC Fix #255. Re-anchor the running sums: every 32*period bars,
 *               and on the bar a large value leaves the window.
 *  121226 MF,CC Fix #692. Faster: each total changes in one step per bar.
 *  121226 MF,CC Streaming: rebuild the totals in locals (MSVC miscompile).
 */

   /**
    * Number of leading input bars {@link Core#wma} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int wmaLookback( int optInTimePeriod )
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
    * computed it a chart draws one output of {@link Core#wma}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int wmaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( wmaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode wmaImpl( int startIdx,
                    int endIdx,
                    double inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      int inIdx;
      int outIdx;
      int i;
      int trailingIdx;
      int j;
      int runEndIdx;
      double periodSum;
      double periodSub;
      double tempReal;
      double trailingValue;
      double weight;
      double newestWeight;
      double divider;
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
      lookbackTotal = optInTimePeriod - 1;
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
      /* To make the rest more efficient, handle exception
       * case where the user is asking for a period of '1'.
       * In that case outputs equals inputs for the requested
       * range.
       */
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outNBElement.value = endIdx - startIdx + 1;
         /* Element loop, not a block copy: the C single-precision variant reads a
          * float array, so a double-sized byte copy would reinterpret and
          * over-read it (#137). Forward order keeps the in-place case correct (#94).
          */
         inIdx = startIdx;
         for( i = 0; i < outNBElement.value; i += 1 ) {
            outReal[i] = inReal[inIdx++];
         }
         return RetCode.SUCCESS ;
      }
      /* Weighted denominator 1+2+...+n = n(n+1)/2. Computed in double: the
       * int product n*(n+1) overflows int32 at n>=46341 (#142).
       */
      newestWeight = (double)optInTimePeriod;
      divider = (double)optInTimePeriod * (optInTimePeriod + 1) / 2.0;
      /* periodSum is the weighted sum (oldest bar 1, newest bar optInTimePeriod)
       * and periodSub the plain sum of the same window. One bar forward, every
       * weight drops by one, which takes periodSub off periodSum, and the new bar
       * enters at full weight.
       *
       * Keep each total's two changes in one parenthesised step: two additions in
       * a row on a total cap the loop's speed. Keep one step a subtraction and the
       * other an addition: clang packs two like ones into a vector register, which
       * makes each total wait for the other. Do not multiply by 1/divider: the
       * average of a flat 100 is then 100.00000000000001.
       */
      outIdx = 0;
      trailingIdx = startIdx - lookbackTotal;
      inIdx = startIdx;
      while( inIdx <= endIdx ) {
         /* Build both totals from the window, at the first bar and again every
          * 6*optInTimePeriod bars: each bar's rounding stays in the totals until
          * the next rebuild, so without it the error grows with the length of the
          * call (#255).
          *
          * Safe when outReal is inReal: the window starts at or after outIdx.
          */
         periodSub = 0.0;
         periodSum = 0.0;
         weight = 1.0;
         for( j = inIdx - lookbackTotal; j <= inIdx; j += 1 ) {
            tempReal = inReal[j];
            periodSub += tempReal;
            periodSum += tempReal * weight;
            weight += 1;
         }
         runEndIdx = inIdx + 6 * optInTimePeriod - 1;
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         /* Read each departing bar before the store: at outReal == inReal it can
          * be the same slot.
          */
         trailingValue = inReal[trailingIdx++];
         outReal[outIdx++] = periodSum / divider;
         inIdx += 1;
         while( inIdx <= runEndIdx ) {
            tempReal = inReal[inIdx++];
            periodSum -= periodSub - tempReal * newestWeight;
            periodSub += tempReal - trailingValue;
            trailingValue = inReal[trailingIdx++];
            outReal[outIdx++] = periodSum / divider;
         }
      }
      /* Set output limits. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode wmaImpl( int startIdx,
                    int endIdx,
                    float inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      int inIdx;
      int outIdx;
      int i;
      int trailingIdx;
      int j;
      int runEndIdx;
      double periodSum;
      double periodSub;
      double tempReal;
      double trailingValue;
      double weight;
      double newestWeight;
      double divider;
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
      lookbackTotal = optInTimePeriod - 1;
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
         inIdx = startIdx;
         for( i = 0; i < outNBElement.value; i += 1 ) {
            outReal[i] = (double)inReal[inIdx++];
         }
         return RetCode.SUCCESS ;
      }
      newestWeight = (double)optInTimePeriod;
      divider = (double)optInTimePeriod * (optInTimePeriod + 1) / 2.0;
      outIdx = 0;
      trailingIdx = startIdx - lookbackTotal;
      inIdx = startIdx;
      while( inIdx <= endIdx ) {
         periodSub = 0.0;
         periodSum = 0.0;
         weight = 1.0;
         for( j = inIdx - lookbackTotal; j <= inIdx; j += 1 ) {
            tempReal = (double)inReal[j];
            periodSub += tempReal;
            periodSum += tempReal * weight;
            weight += 1;
         }
         runEndIdx = inIdx + 6 * optInTimePeriod - 1;
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         trailingValue = (double)inReal[trailingIdx++];
         outReal[outIdx++] = periodSum / divider;
         inIdx += 1;
         while( inIdx <= runEndIdx ) {
            tempReal = (double)inReal[inIdx++];
            periodSum -= periodSub - tempReal * newestWeight;
            periodSub += tempReal - trailingValue;
            trailingValue = (double)inReal[trailingIdx++];
            outReal[outIdx++] = periodSum / divider;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Linearly weighted moving average: each of the last N prices is weighted by
    * its position, oldest getting weight 1 and newest weight N. Smooths price
    * while emphasizing recent bars.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/wma">ta-lib.org/functions/wma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input. Allowed since 0.6.5 (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#wmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/data series.
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Weighted moving average series. Must hold at least
    *        {@code endIdx - max(startIdx, wmaLookback(...)) + 1} values, and never be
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
    * @see Core#ema
    * @see Core#ma
    * @see Core#dema
    * @see Core#tema
    */
   public OutRange wma( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("WMA", startIdx, endIdx);
      int guardStart = clampedStart("WMA", startIdx, wmaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("WMA", "inReal", inReal, guardInLen);
      requireLength("WMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = wmaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("WMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Linearly weighted moving average: each of the last N prices is weighted by
    * its position, oldest getting weight 1 and newest weight N. Smooths price
    * while emphasizing recent bars.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/wma">ta-lib.org/functions/wma</a>.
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
    * {@link Core#wmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/data series.
    * @param optInTimePeriod Number of bars in the weighting window (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Weighted moving average series. Must hold at least
    *        {@code endIdx - max(startIdx, wmaLookback(...)) + 1} values, and never be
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
    * @see Core#ema
    * @see Core#ma
    * @see Core#dema
    * @see Core#tema
    */
   public OutRange wma( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("WMA", startIdx, endIdx);
      int guardStart = clampedStart("WMA", startIdx, wmaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("WMA", "inReal", inReal, guardInLen);
      requireLength("WMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = wmaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("WMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using wma_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live WMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#wma} over the same series.
    * Open with {@link Core#wmaOpen}; there is no close — the handle is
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
   public static final class WmaStream {
      private double periodSub;
      private double divider;
      private double periodSum;
      private double cur_outReal;
      private double optInTimePeriod;
      private double trailingValue;
      private int barsUntilAnchor;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_inReal;
      private int winPos_j;
      private int winCap_j;
      private double[] win_j_inReal;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private int outRangeBegIdx;

      private WmaStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#wma} reports over the same bars: the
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
            throw failure("WMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private WmaStream( WmaStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.optInTimePeriod = other.optInTimePeriod;
         this.barsUntilAnchor = other.barsUntilAnchor;
         this.trailingValue = other.trailingValue;
         this.periodSum = other.periodSum;
         this.periodSub = other.periodSub;
         this.divider = other.divider;
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_inReal = other.ring_trailingIdx_inReal.clone();
         this.winPos_j = other.winPos_j;
         this.winCap_j = other.winCap_j;
         this.win_j_inReal = other.win_j_inReal.clone();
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
               throw failure("WMA update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("WMA update", "inReal");
            Core.wmaRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("WMA update", "inReal");
         Core.wmaStepImpl(this, inReal);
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
            throw nonFiniteBar("WMA peek", "inReal");
         WmaStream sp = this;
         int j;
         double tempReal;
         double weight;
         double windowSub;
         double windowSum;
         int barsUntilAnchor = sp.barsUntilAnchor;
         double cur_outReal;
         double periodSub = sp.periodSub;
         double periodSum = sp.periodSum;
         double trailingValue = sp.trailingValue;
         int pkSlot0;
         double pkVal0;
         int pkIdx0;
         if( sp.left < 0 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         pkSlot0 = sp.winPos_j;
         pkVal0 = inReal;
         barsUntilAnchor -= 1;
         if( barsUntilAnchor <= 0 ) {
            /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
             * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
             */
            windowSub = 0.0;
            windowSum = 0.0;
            weight = 1.0;
            for( j = sp.winCap_j - 1; j >= 0; j -= 1 ) {
               pkIdx0 = (sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j;
               tempReal = (pkIdx0 != pkSlot0) ? sp.win_j_inReal[pkIdx0] : pkVal0;
               windowSub += tempReal;
               windowSum += tempReal * weight;
               weight += 1;
            }
         } else {
            tempReal = inReal;
            /* Step the total itself and divide a copy: a C# stream reloads a total
             * it divides after this branch, and a stepped copy lengthens the open
             * loop's chain.
             */
            periodSum -= periodSub - tempReal * sp.optInTimePeriod;
            windowSum = periodSum;
            periodSub += tempReal - trailingValue;
         }
         /* Read before the store below: at outReal == inReal it can be the same slot. */
         cur_outReal = windowSum / sp.divider;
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
      public WmaStream clone() {
         return new WmaStream(this);
      }
   }
   private static void wmaStepImpl( WmaStream sp, double inReal )
   {
      int j;
      double tempReal;
      double weight;
      double windowSub;
      double windowSum;
      int ringPosL_trailingIdx;
      int ringCapL_trailingIdx;
      sp.win_j_inReal[sp.winPos_j] = inReal;
      sp.barsUntilAnchor -= 1;
      if( sp.barsUntilAnchor <= 0 ) {
         sp.barsUntilAnchor = (int) (6 * sp.optInTimePeriod);
         /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
          * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
          */
         windowSub = 0.0;
         windowSum = 0.0;
         weight = 1.0;
         for( j = sp.winCap_j - 1; j >= 0; j -= 1 ) {
            tempReal = sp.win_j_inReal[(sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j];
            windowSub += tempReal;
            windowSum += tempReal * weight;
            weight += 1;
         }
         sp.periodSub = windowSub;
         sp.periodSum = windowSum;
      } else {
         tempReal = inReal;
         /* Step the total itself and divide a copy: a C# stream reloads a total
          * it divides after this branch, and a stepped copy lengthens the open
          * loop's chain.
          */
         sp.periodSum -= sp.periodSub - tempReal * sp.optInTimePeriod;
         windowSum = sp.periodSum;
         sp.periodSub += tempReal - sp.trailingValue;
      }
      /* Read before the store below: at outReal == inReal it can be the same slot. */
      sp.trailingValue = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
      sp.cur_outReal = windowSum / sp.divider;
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
      sp.winPos_j = sp.winPos_j + 1;
      if( sp.winPos_j >= sp.winCap_j ) {
         sp.winPos_j = 0;
      }
   }
   private static void wmaRareStepImpl( WmaStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode wmaOpenImpl( WmaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int inIdx;
      int outIdx;
      int i = 0;
      int trailingIdx;
      int j = 0;
      int barsUntilAnchor;
      double trailingValue;
      double periodSum;
      double periodSub;
      double tempReal = 0;
      double weight = 0;
      double divider;
      double windowSub = 0;
      double windowSum = 0;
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
         int fillLb = wmaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.optInTimePeriod = optInTimePeriod;
         sp.barsUntilAnchor = 0;
         sp.trailingValue = 0.0;
         sp.periodSum = 0.0;
         sp.periodSub = 0.0;
         sp.divider = 0.0;
         sp.ringPos_trailingIdx = 0;
         sp.ringCap_trailingIdx = 0;
         sp.ring_trailingIdx_inReal = new double[1];
         sp.winPos_j = 0;
         sp.winCap_j = 1;
         sp.win_j_inReal = new double[1];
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
      /* Keep periodSub and trailingValue apart in this list: it orders the C
       * handle, and side by side gcc loads the two as one 16-byte value the last
       * bar stored as two, which stalls every Update.
       */
      lookbackTotal = optInTimePeriod - 1;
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
      /* Weighted denominator 1+2+...+n = n(n+1)/2. Computed in double: the
       * int product n*(n+1) overflows int32 at n>=46341 (#142).
       */
      divider = (double)optInTimePeriod * (optInTimePeriod + 1) / 2.0;
      outIdx = 0;
      trailingIdx = startIdx - lookbackTotal;
      inIdx = startIdx;
      trailingValue = 0.0;
      periodSub = trailingValue;
      periodSum = periodSub;
      /* The first bar counts as due: the window scan below also primes the totals. */
      barsUntilAnchor = 1;
      while( inIdx <= endIdx ) {
         barsUntilAnchor -= 1;
         if( barsUntilAnchor <= 0 ) {
            barsUntilAnchor = 6 * optInTimePeriod;
            /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
             * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
             */
            windowSub = 0.0;
            windowSum = 0.0;
            weight = 1.0;
            for( j = inIdx - lookbackTotal; j <= inIdx; j += 1 ) {
               tempReal = inReal[j];
               windowSub += tempReal;
               windowSum += tempReal * weight;
               weight += 1;
            }
            periodSub = windowSub;
            periodSum = windowSum;
         } else {
            tempReal = inReal[inIdx];
            /* Step the total itself and divide a copy: a C# stream reloads a total
             * it divides after this branch, and a stepped copy lengthens the open
             * loop's chain.
             */
            periodSum -= periodSub - tempReal * optInTimePeriod;
            windowSum = periodSum;
            periodSub += tempReal - trailingValue;
         }
         /* Read before the store below: at outReal == inReal it can be the same slot. */
         trailingValue = inReal[trailingIdx];
         trailingIdx += 1;
         outReal[outIdx++ * outStride] = windowSum / divider;
         inIdx += 1;
      }
      /* Set output limits. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingIdx = inIdx - trailingIdx;
      if( cap_trailingIdx < 1 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inReal = new double[allocN_trailingIdx];
      System.arraycopy(inReal, historyLen - cap_trailingIdx, capRing_trailingIdx_inReal, 0, cap_trailingIdx);
      int cap_j = (int)(lookbackTotal + 1);
      if( cap_j < 1 || cap_j > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      double[] capWin_j_inReal = new double[cap_j];
      System.arraycopy(inReal, historyLen - cap_j, capWin_j_inReal, 0, cap_j);
      sp.optInTimePeriod = optInTimePeriod;
      sp.barsUntilAnchor = barsUntilAnchor;
      sp.trailingValue = trailingValue;
      sp.periodSum = periodSum;
      sp.periodSub = periodSub;
      sp.divider = divider;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
      sp.winPos_j = 0;
      sp.winCap_j = cap_j;
      sp.win_j_inReal = capWin_j_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* wmaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   WmaStream wmaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      WmaStream sp = new WmaStream();
      RetCode retCode = wmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("WMA openAndFill", inReal.length, startIdx, wmaLookback(optInTimePeriod));
      }
      throw streamFailure("WMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind wmaOpen (composition seam). */
   WmaStream wmaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      WmaStream sp = new WmaStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = wmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("WMA open", inReal.length, startIdx, wmaLookback(optInTimePeriod));
      }
      throw streamFailure("WMA open", retCode);
   }
   /**
    * Open a live WMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#wma} at that bar.
    * <p>The history must hold at least {@code wmaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public WmaStream wmaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("WMA open", "inReal", inReal);
      requireHistory("WMA open", inReal.length);
      return wmaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#wmaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#wma} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link WmaStream#outRange()}.
    */
   public WmaStream wmaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("WMA openAndFill", "inReal", inReal);
      requireHistory("WMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("WMA openAndFill", inReal.length, wmaLookback(optInTimePeriod));
      requireLength("WMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("WMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return wmaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double wmaStepTape( WmaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      int j;
      double tempReal;
      double weight;
      double windowSub;
      double windowSum;
      sp.barsUntilAnchor -= 1;
      if( sp.barsUntilAnchor <= 0 ) {
         sp.barsUntilAnchor = (int) (6 * sp.optInTimePeriod);
         /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
          * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
          */
         windowSub = 0.0;
         windowSum = 0.0;
         weight = 1.0;
         for( j = sp.winCap_j - 1; j >= 0; j -= 1 ) {
            tempReal = tape[(tapeBase - j) & tapeMask];
            windowSub += tempReal;
            windowSum += tempReal * weight;
            weight += 1;
         }
         sp.periodSub = windowSub;
         sp.periodSum = windowSum;
      } else {
         tempReal = inReal;
         /* Step the total itself and divide a copy: a C# stream reloads a total
          * it divides after this branch, and a stepped copy lengthens the open
          * loop's chain.
          */
         sp.periodSum -= sp.periodSub - tempReal * sp.optInTimePeriod;
         windowSum = sp.periodSum;
         sp.periodSub += tempReal - sp.trailingValue;
      }
      /* Read before the store below: at outReal == inReal it can be the same slot. */
      sp.trailingValue = tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
      sp.cur_outReal = windowSum / sp.divider;
      sp.left--;
      return sp.cur_outReal;
   }
   private double wmaPeekTape( WmaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      int j;
      double tempReal;
      double weight;
      double windowSub;
      double windowSum;
      int barsUntilAnchor = sp.barsUntilAnchor;
      double cur_outReal;
      double periodSub = sp.periodSub;
      double periodSum = sp.periodSum;
      double trailingValue = sp.trailingValue;
      int pkSlot0;
      double pkVal0;
      pkSlot0 = tapeBase & tapeMask;
      pkVal0 = inReal;
      barsUntilAnchor -= 1;
      if( barsUntilAnchor <= 0 ) {
         /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
          * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
          */
         windowSub = 0.0;
         windowSum = 0.0;
         weight = 1.0;
         for( j = sp.winCap_j - 1; j >= 0; j -= 1 ) {
            tempReal = (((tapeBase - j) & tapeMask) != pkSlot0) ? tape[(tapeBase - j) & tapeMask] : pkVal0;
            windowSub += tempReal;
            windowSum += tempReal * weight;
            weight += 1;
         }
      } else {
         tempReal = inReal;
         /* Step the total itself and divide a copy: a C# stream reloads a total
          * it divides after this branch, and a stepped copy lengthens the open
          * loop's chain.
          */
         periodSum -= periodSub - tempReal * sp.optInTimePeriod;
         windowSum = periodSum;
         periodSub += tempReal - trailingValue;
      }
      /* Read before the store below: at outReal == inReal it can be the same slot. */
      cur_outReal = windowSum / sp.divider;
      return cur_outReal;
   }
   private int wmaTapeDetach( WmaStream sp )
   {
      int reach = 0;
      sp.ring_trailingIdx_inReal = new double[0];
      if( sp.ringCap_trailingIdx > reach ) {
         reach = sp.ringCap_trailingIdx;
      }
      sp.win_j_inReal = new double[0];
      if( sp.winCap_j - 1 > reach ) {
         reach = sp.winCap_j - 1;
      }
      return reach;
   }
