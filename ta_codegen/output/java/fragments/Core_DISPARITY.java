/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  BK       Bharat Kaurav
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121126 BK,CC  First version (issue #698).
 *  121126 MF,CC  Only an in-place call allocates. C batch alternate: a dead
 *                window zeroes its average, and the quotient is stored, then
 *                overwritten, so gcc vectorizes. Rust stream alternate: the
 *                first version's allocation.
 */

   /**
    * Number of leading input bars {@link Core#disparity} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Period of the moving average (default 20; range
    *        2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type (default 0 = SMA; values: 0=SMA,
    *        1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int disparityLookback( int optInTimePeriod, MAType optInMAType )
   {
      if( optInMAType == null ) {
         return -1;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      return maLookback(optInTimePeriod, optInMAType) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#disparity}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Period of the moving average (default 20; range
    *        2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type (default 0 = SMA; values: 0=SMA,
    *        1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int disparityDisplayShift( int optInTimePeriod, MAType optInMAType, int outputIdx )
   {
      if( disparityLookback( optInTimePeriod, optInMAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode disparityImpl( int startIdx,
                          int endIdx,
                          double inReal[],
                          int optInTimePeriod,
                          MAType optInMAType,
                          MInteger outBegIdx,
                          MInteger outNBElement,
                          double outReal[] )
   {
      double[] tempBuffer;
      RetCode retCode;
      double x;
      double average;
      int isAllocated;
      int lookback;
      int windowed;
      int zeroRun;
      int beg;
      int nb;
      int i;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( maLookback(optInTimePeriod, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* In place, an average written to outReal would overwrite input the map
       * still reads; only then does it go to scratch.
       */
      isAllocated = 0;
      if( inReal == outReal ) {
         isAllocated = 1;
         tempBuffer = new double[(int)((endIdx - startIdx + 1) * 1)];
      } else {
         tempBuffer = outReal;
      }
      OutRange _xr0 = ma(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      lookback = maLookback(optInTimePeriod, optInMAType);
      beg = outBegIdx.value;
      nb = outNBElement.value;
      /* The windowed types leave a rounding residue, not 0, over a window of
       * zero bars; zeroRun answers those bars with 0 as the spec does.
       */
      windowed = (optInMAType == MAType.SMA || optInMAType == MAType.WMA || optInMAType == MAType.TRIMA || optInMAType == MAType.HMA) ? 1 : 0;
      zeroRun = 0;
      for( i = beg - lookback; i < beg; i += 1 ) {
         zeroRun = (Math.abs(inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
      }
      for( i = 0; i < nb; i += 1 ) {
         x = inReal[beg + i];
         average = tempBuffer[i];
         zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
         if( windowed != 0 && zeroRun > lookback ) {
            zeroRun = lookback;
            outReal[i] = 0.0;
         } else if( average != 0.0 ) {
            outReal[i] = (x - average) / average * 100.0;
         } else {
            outReal[i] = 0.0;
         }
      }
      return RetCode.SUCCESS ;
   }
   RetCode disparityImpl( int startIdx,
                          int endIdx,
                          float inReal[],
                          int optInTimePeriod,
                          MAType optInMAType,
                          MInteger outBegIdx,
                          MInteger outNBElement,
                          double outReal[] )
   {
      double[] tempBuffer;
      RetCode retCode;
      double x;
      double average;
      int isAllocated;
      int lookback;
      int windowed;
      int zeroRun;
      int beg;
      int nb;
      int i;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( maLookback(optInTimePeriod, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      isAllocated = 0;
      if( false ) {
         isAllocated = 1;
         tempBuffer = new double[(int)((endIdx - startIdx + 1) * 1)];
      } else {
         tempBuffer = outReal;
      }
      OutRange _xr0 = ma(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      lookback = maLookback(optInTimePeriod, optInMAType);
      beg = outBegIdx.value;
      nb = outNBElement.value;
      windowed = (optInMAType == MAType.SMA || optInMAType == MAType.WMA || optInMAType == MAType.TRIMA || optInMAType == MAType.HMA) ? 1 : 0;
      zeroRun = 0;
      for( i = beg - lookback; i < beg; i += 1 ) {
         zeroRun = (Math.abs((double)inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
      }
      for( i = 0; i < nb; i += 1 ) {
         x = (double)inReal[beg + i];
         average = tempBuffer[i];
         zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
         if( windowed != 0 && zeroRun > lookback ) {
            zeroRun = lookback;
            outReal[i] = 0.0;
         } else if( average != 0.0 ) {
            outReal[i] = (x - average) / average * 100.0;
         } else {
            outReal[i] = 0.0;
         }
      }
      return RetCode.SUCCESS ;
   }
   /**
    * Disparity Index: how far the input stands from its moving average, in
    * percent of that average. 0 on the average, +12 when the input is 12% above
    * it and -25 when it is 25% below. A large reading marks a price stretched
    * from its recent mean; a cross of 0 is a cross of the average.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/disparity">ta-lib.org/functions/disparity</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The moving average is the divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.</li>
    * <li>With SMA, WMA, TRIMA or HMA, 0 once the last lookback + 1 bars are all exactly zero (N bars for all but HMA). Any other type gives 0 only where its average is exactly 0; until then a zero input gives -100.</li>
    * <li>An average that overshoots the input (DEMA, TEMA, T3, HMA, ZLEMA) can turn negative after a sharp drop in a positive series, which flips the sign of the output.</li>
    * <li>{@code TA_MAType_MAMA} ignores the period.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#disparityLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input data series.
    * @param optInTimePeriod Period of the moving average (default 20; range
    *        2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type (default 0 = SMA; values: 0=SMA,
    *        1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outReal Distance of the input from its moving average, in percent
    *        of the average. Must hold at least
    *        {@code endIdx - max(startIdx, disparityLookback(...)) + 1} values, and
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
    * @see Core#ppo
    * @see Core#maenv
    * @see Core#rocp
    */
   public OutRange disparity( int startIdx,
                              int endIdx,
                              double inReal[],
                              int optInTimePeriod,
                              MAType optInMAType,
                              double outReal[] )
   {
      requireIndexRange("DISPARITY", startIdx, endIdx);
      requireArgument("DISPARITY", "optInMAType", optInMAType);
      int guardStart = clampedStart("DISPARITY", startIdx, disparityLookback(optInTimePeriod, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DISPARITY", "inReal", inReal, guardInLen);
      requireLength("DISPARITY", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = disparityImpl(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DISPARITY", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Disparity Index: how far the input stands from its moving average, in
    * percent of that average. 0 on the average, +12 when the input is 12% above
    * it and -25 when it is 25% below. A large reading marks a price stretched
    * from its recent mean; a cross of 0 is a cross of the average.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/disparity">ta-lib.org/functions/disparity</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The moving average is the divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.</li>
    * <li>With SMA, WMA, TRIMA or HMA, 0 once the last lookback + 1 bars are all exactly zero (N bars for all but HMA). Any other type gives 0 only where its average is exactly 0; until then a zero input gives -100.</li>
    * <li>An average that overshoots the input (DEMA, TEMA, T3, HMA, ZLEMA) can turn negative after a sharp drop in a positive series, which flips the sign of the output.</li>
    * <li>{@code TA_MAType_MAMA} ignores the period.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#disparityLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input data series.
    * @param optInTimePeriod Period of the moving average (default 20; range
    *        2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type (default 0 = SMA; values: 0=SMA,
    *        1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outReal Distance of the input from its moving average, in percent
    *        of the average. Must hold at least
    *        {@code endIdx - max(startIdx, disparityLookback(...)) + 1} values, and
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
    * @see Core#ppo
    * @see Core#maenv
    * @see Core#rocp
    */
   public OutRange disparity( int startIdx,
                              int endIdx,
                              float inReal[],
                              int optInTimePeriod,
                              MAType optInMAType,
                              double outReal[] )
   {
      requireIndexRange("DISPARITY", startIdx, endIdx);
      requireArgument("DISPARITY", "optInMAType", optInMAType);
      int guardStart = clampedStart("DISPARITY", startIdx, disparityLookback(optInTimePeriod, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DISPARITY", "inReal", inReal, guardInLen);
      requireLength("DISPARITY", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = disparityImpl(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DISPARITY", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live DISPARITY stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#disparity} over the same series.
    * Open with {@link Core#disparityOpen}; there is no close — the handle is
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
   public static final class DisparityStream {
      private Core core;
      private int optInTimePeriod;
      private MAType optInMAType;
      private double cur_outReal;
      private int lookback;
      private int windowed;
      private int zeroRun;
      private MaStream sub0;
      private int outRangeBegIdx;
      private int outRangeCount;

      private DisparityStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#disparity} reports over the same bars: the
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
            throw failure("DISPARITY advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private DisparityStream( DisparityStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInMAType = other.optInMAType;
         this.cur_outReal = other.cur_outReal;
         this.lookback = other.lookback;
         this.windowed = other.windowed;
         this.zeroRun = other.zeroRun;
         this.sub0 = new MaStream(other.sub0);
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
            throw failure("DISPARITY update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("DISPARITY update", "inReal");
         core.disparityStepImpl(this, inReal);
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
            throw nonFiniteBar("DISPARITY peek", "inReal");
         DisparityStream sp = this;
         double average = 0.0;
         double x = 0.0;
         double cur_tempBuffer = 0.0;
         double cur_outReal = 0.0;
         /* Pipeline the new bar through the sub-streams (batch tail order). */
         cur_tempBuffer = sp.sub0.peek(inReal);
         int lookback = sp.lookback;
         int windowed = sp.windowed;
         int zeroRun = sp.zeroRun;
         /* Combine map (batch tail, per bar). */
         cur_outReal = cur_tempBuffer;
         x = inReal;
         average = cur_outReal;
         zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
         if( windowed != 0 && zeroRun > lookback ) {
            zeroRun = lookback;
            cur_outReal = 0.0;
         } else if( average != 0.0 ) {
            cur_outReal = (x - average) / average * 100.0;
         } else {
            cur_outReal = 0.0;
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
      public DisparityStream clone() {
         return new DisparityStream(this);
      }
   }
   private void disparityStepImpl( DisparityStream sp, double inReal )
   {
      double average = 0.0;
      double x = 0.0;
      double cur_tempBuffer = 0.0;
      double cur_outReal = 0.0;
      /* Pipeline the new bar through the sub-streams (batch tail order). */
      cur_tempBuffer = sp.sub0.update(inReal);
      int lookback = sp.lookback;
      int windowed = sp.windowed;
      int zeroRun = sp.zeroRun;
      /* Combine map (batch tail, per bar). */
      cur_outReal = cur_tempBuffer;
      x = inReal;
      average = cur_outReal;
      zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
      if( windowed != 0 && zeroRun > lookback ) {
         zeroRun = lookback;
         cur_outReal = 0.0;
      } else if( average != 0.0 ) {
         cur_outReal = (x - average) / average * 100.0;
      } else {
         cur_outReal = 0.0;
      }
      sp.zeroRun = zeroRun;
      sp.cur_outReal = cur_outReal;
   }
   private RetCode disparityOpenImpl( DisparityStream sp, double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double[] tempBuffer;
      RetCode retCode;
      double x = 0;
      double average = 0;
      int isAllocated;
      int lookback;
      int windowed;
      int zeroRun;
      int beg;
      int nb;
      int i;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( historyLen < disparityLookback(optInTimePeriod, optInMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      double[] sc_outReal = outStride == 1 ? outReal : new double[historyLen];
      if( maLookback(optInTimePeriod, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* In place, an average written to outReal would overwrite input the map
       * still reads; only then does it go to scratch.
       */
      isAllocated = 0;
      tempBuffer = sc_outReal;
      /* Sub-stream 0: ma over `inReal`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub0 = maOpenAndFillInternal(inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, tempBuffer);
      retCode = RetCode.SUCCESS;
      lookback = maLookback(optInTimePeriod, optInMAType);
      beg = outBegIdx.value;
      nb = outNBElement.value;
      /* The windowed types leave a rounding residue, not 0, over a window of
       * zero bars; zeroRun answers those bars with 0 as the spec does.
       */
      windowed = (optInMAType == MAType.SMA || optInMAType == MAType.WMA || optInMAType == MAType.TRIMA || optInMAType == MAType.HMA) ? 1 : 0;
      zeroRun = 0;
      for( i = beg - lookback; i < beg; i += 1 ) {
         zeroRun = (Math.abs(inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
      }
      for( i = 0; i < nb; i += 1 ) {
         x = inReal[beg + i];
         average = tempBuffer[i];
         zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
         if( windowed != 0 && zeroRun > lookback ) {
            zeroRun = lookback;
            sc_outReal[i] = 0.0;
         } else if( average != 0.0 ) {
            sc_outReal[i] = (x - average) / average * 100.0;
         } else {
            sc_outReal[i] = 0.0;
         }
      }
      /* Capture the live producer state + sub handles. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInMAType = optInMAType;
      sp.sub0 = sub0;
      sp.lookback = lookback;
      sp.windowed = windowed;
      sp.zeroRun = zeroRun;
      sp.cur_outReal = sc_outReal[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* disparityOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   DisparityStream disparityOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      DisparityStream sp = new DisparityStream(this);
      RetCode retCode = disparityOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DISPARITY openAndFill", inReal.length, startIdx, disparityLookback(optInTimePeriod, optInMAType));
      }
      throw streamFailure("DISPARITY openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind disparityOpen (composition seam). */
   DisparityStream disparityOpenInternal( double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType )
   {
      DisparityStream sp = new DisparityStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = disparityOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DISPARITY open", inReal.length, startIdx, disparityLookback(optInTimePeriod, optInMAType));
      }
      throw streamFailure("DISPARITY open", retCode);
   }
   /**
    * Open a live DISPARITY stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#disparity} at that bar.
    * <p>The history must hold at least {@code disparityLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link MAType#DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public DisparityStream disparityOpen( double inReal[], int optInTimePeriod, MAType optInMAType )
   {
      requireArgument("DISPARITY open", "inReal", inReal);
      requireHistory("DISPARITY open", inReal.length);
      requireArgument("DISPARITY open", "optInMAType", optInMAType);
      return disparityOpenInternal(inReal, 0, optInTimePeriod, optInMAType);
   }
   /**
    * {@link Core#disparityOpen} that also fills the output array(s) bit-identically
    * to {@link Core#disparity} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link DisparityStream#outRange()}.
    */
   public DisparityStream disparityOpenAndFill( double inReal[], int optInTimePeriod, MAType optInMAType, double outReal[] )
   {
      requireArgument("DISPARITY openAndFill", "inReal", inReal);
      requireHistory("DISPARITY openAndFill", inReal.length);
      requireArgument("DISPARITY openAndFill", "optInMAType", optInMAType);
      int guardOutLen = openFillCount("DISPARITY openAndFill", inReal.length, disparityLookback(optInTimePeriod, optInMAType));
      requireLength("DISPARITY openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("DISPARITY openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return disparityOpenAndFillInternal(inReal, 0, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
   }
