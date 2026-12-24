/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin (@kevinlincg)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  081226 KL   Initial version (#206).
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC Fix #690. Faster: each output from the one two bars back.
 */

/* Using efi_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

   /**
    * Number of leading input bars {@link Core#efi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod EMA period applied to the force series (default 13;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int efiLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 13;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      /* One bar forms the first close-to-close change. */
      return 1 + emaLookback(optInTimePeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#efi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod EMA period applied to the force series (default 13;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int efiDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( efiLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode efiImpl( int startIdx,
                    int endIdx,
                    double inClose[],
                    double inVolume[],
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
      double newMA;
      double prevClose;
      double force;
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
         optInTimePeriod = 13;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = efiLookback(optInTimePeriod);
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
         prevClose = inClose[today - 1];
         while( today <= endIdx ) {
            force = (inClose[today] - prevClose) * inVolume[today];
            prevClose = inClose[today];
            outReal[outIdx] = force;
            outIdx = outIdx + 1;
            today = today + 1;
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
      outBegIdx.value = startIdx;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevClose = inClose[0];
         force = (inClose[1] - prevClose) * inVolume[1];
         prevClose = inClose[1];
         prevMA = force;
         today = 2;
      } else {
         today = startIdx - lookbackTotal + 1;
         prevClose = inClose[today - 1];
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            force = (inClose[today] - prevClose) * inVolume[today];
            prevClose = inClose[today];
            tempReal += force;
            today = today + 1;
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      backMA = emaBeta * 0.0;
      while( today <= startIdx ) {
         tempReal = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         today = today + 1;
      }
      outReal[0] = prevMA;
      outIdx = 1;
      while( today < endIdx ) {
         tempReal = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = (inClose[today + 1] - prevClose) * inVolume[today + 1];
         prevClose = inClose[today + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         outReal[outIdx] = backMA;
         outReal[outIdx + 1] = prevMA;
         outIdx = outIdx + 2;
         today = today + 2;
      }
      if( today <= endIdx ) {
         tempReal = (inClose[today] - prevClose) * inVolume[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         outReal[outIdx] = backMA;
         outIdx = outIdx + 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode efiImpl( int startIdx,
                    int endIdx,
                    float inClose[],
                    float inVolume[],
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
      double newMA;
      double prevClose;
      double force;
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
         optInTimePeriod = 13;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = efiLookback(optInTimePeriod);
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
         prevClose = (double)inClose[today - 1];
         while( today <= endIdx ) {
            force = ((double)inClose[today] - prevClose) * (double)inVolume[today];
            prevClose = (double)inClose[today];
            outReal[outIdx] = force;
            outIdx = outIdx + 1;
            today = today + 1;
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
      outBegIdx.value = startIdx;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevClose = (double)inClose[0];
         force = ((double)inClose[1] - prevClose) * (double)inVolume[1];
         prevClose = (double)inClose[1];
         prevMA = force;
         today = 2;
      } else {
         today = startIdx - lookbackTotal + 1;
         prevClose = (double)inClose[today - 1];
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            force = ((double)inClose[today] - prevClose) * (double)inVolume[today];
            prevClose = (double)inClose[today];
            tempReal += force;
            today = today + 1;
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      backMA = emaBeta * 0.0;
      while( today <= startIdx ) {
         tempReal = ((double)inClose[today] - prevClose) * (double)inVolume[today];
         prevClose = (double)inClose[today];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         today = today + 1;
      }
      outReal[0] = prevMA;
      outIdx = 1;
      while( today < endIdx ) {
         tempReal = ((double)inClose[today] - prevClose) * (double)inVolume[today];
         prevClose = (double)inClose[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = ((double)inClose[today + 1] - prevClose) * (double)inVolume[today + 1];
         prevClose = (double)inClose[today + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         outReal[outIdx] = backMA;
         outReal[outIdx + 1] = prevMA;
         outIdx = outIdx + 2;
         today = today + 2;
      }
      if( today <= endIdx ) {
         tempReal = ((double)inClose[today] - prevClose) * (double)inVolume[today];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         outReal[outIdx] = backMA;
         outIdx = outIdx + 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Alexander Elder's Force Index (<i>Trading for a Living</i>, 1993):
    * volume-weighted momentum. Each bar's close-to-close move is weighted by
    * that bar's volume, and the result is smoothed with an exponential moving
    * average. The sign is the direction of the move; the size combines how far
    * price travelled with how much volume stood behind it. Elder reads two
    * settings — 2 for the short term, which he pairs with a 22-period EMA of
    * price to mark corrections against an established trend, and 13 for the
    * intermediate term, the default here. A divergence against price can be
    * confirmed by a zero-line cross. Beyond Elder, much longer settings are
    * also in use, 100 or so, for the longer-term balance between buyers and
    * sellers. Nothing normalises the result, so it scales with the instrument's
    * own volume: read its sign and its shape over time, not its level against
    * another instrument.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/efi">ta-lib.org/functions/efi</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#efiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inClose Close price of each bar.
    * @param inVolume Volume of each bar.
    * @param optInTimePeriod EMA period applied to the force series (default 13;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Smoothed force. Must hold at least
    *        {@code endIdx - max(startIdx, efiLookback(...)) + 1} values, and never be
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
    * @see Core#ad
    * @see Core#ema
    * @see Core#mfi
    * @see Core#obv
    * @see Core#pvo
    */
   public OutRange efi( int startIdx,
                        int endIdx,
                        double inClose[],
                        double inVolume[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("EFI", startIdx, endIdx);
      int guardStart = clampedStart("EFI", startIdx, efiLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("EFI", "inClose", inClose, guardInLen);
      requireLength("EFI", "inVolume", inVolume, guardInLen);
      requireLength("EFI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = efiImpl(startIdx, endIdx, inClose, inVolume, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("EFI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Alexander Elder's Force Index (<i>Trading for a Living</i>, 1993):
    * volume-weighted momentum. Each bar's close-to-close move is weighted by
    * that bar's volume, and the result is smoothed with an exponential moving
    * average. The sign is the direction of the move; the size combines how far
    * price travelled with how much volume stood behind it. Elder reads two
    * settings — 2 for the short term, which he pairs with a 22-period EMA of
    * price to mark corrections against an established trend, and 13 for the
    * intermediate term, the default here. A divergence against price can be
    * confirmed by a zero-line cross. Beyond Elder, much longer settings are
    * also in use, 100 or so, for the longer-term balance between buyers and
    * sellers. Nothing normalises the result, so it scales with the instrument's
    * own volume: read its sign and its shape over time, not its level against
    * another instrument.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/efi">ta-lib.org/functions/efi</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#efiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inClose Close price of each bar.
    * @param inVolume Volume of each bar.
    * @param optInTimePeriod EMA period applied to the force series (default 13;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Smoothed force. Must hold at least
    *        {@code endIdx - max(startIdx, efiLookback(...)) + 1} values, and never be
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
    * @see Core#ad
    * @see Core#ema
    * @see Core#mfi
    * @see Core#obv
    * @see Core#pvo
    */
   public OutRange efi( int startIdx,
                        int endIdx,
                        float inClose[],
                        float inVolume[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("EFI", startIdx, endIdx);
      int guardStart = clampedStart("EFI", startIdx, efiLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("EFI", "inClose", inClose, guardInLen);
      requireLength("EFI", "inVolume", inVolume, guardInLen);
      requireLength("EFI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = efiImpl(startIdx, endIdx, inClose, inVolume, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("EFI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live EFI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#efi} over the same series.
    * Open with {@link Core#efiOpen}; there is no close — the handle is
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
   public static final class EfiStream {
      private int outRangeBegIdx;
      private double emaBeta2;
      private double emaK;
      private double held;
      private double cur_outReal;
      private double prevClose;
      private double backMA;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;

      private EfiStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#efi} reports over the same bars: the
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
            throw failure("EFI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private EfiStream( EfiStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.prevClose = other.prevClose;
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
      public double update( double inClose, double inVolume ) {
         int left = this.left;
         if( left <= 0 ) {
            if( (left & 0x7FFFFFFF) == 0 )
               throw failure("EFI update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inClose) || !Double.isFinite(inVolume) )
               throw nonFiniteBar("EFI update", !Double.isFinite(inClose) ? "inClose" : "inVolume");
            Core.efiRareStepImpl(this, inClose, inVolume);
            this.left = left - 1;
            return this.cur_outReal;
         }
         Core.efiStepImpl(this, inClose, inVolume);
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
      public double peek( double inClose, double inVolume ) {
         EfiStream sp = this;
         double cur_outReal = 0.0;
         {
            double tempReal;
            double tempK;
            double newMA;
            double backMA = sp.backMA;
            double held = sp.held;
            double prevClose = sp.prevClose;
            tempReal = (inClose - prevClose) * inVolume;
            if( !Double.isFinite(tempReal) )
               efiRefuseBar("EFI peek", inClose, inVolume);
            tempK = sp.emaK * tempReal;
            newMA = held + tempK;
            newMA = Math.fma(sp.emaBeta2, backMA, newMA);
            cur_outReal = newMA;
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
      public EfiStream clone() {
         return new EfiStream(this);
      }
   }
   private static void efiRefuseBar( String where, double inClose, double inVolume )
   {
      if( !Double.isFinite(inClose) || !Double.isFinite(inVolume) )
         throw nonFiniteBar(where, !Double.isFinite(inClose) ? "inClose" : "inVolume");
   }
   private static void efiStepImpl( EfiStream sp, double inClose, double inVolume )
   {
      double tempReal;
      double tempK;
      double newMA;
      tempReal = (inClose - sp.prevClose) * inVolume;
      if( !Double.isFinite(tempReal) )
         efiRefuseBar("EFI update", inClose, inVolume);
      sp.prevClose = inClose;
      tempK = sp.emaK * tempReal;
      newMA = sp.held + tempK;
      sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
      newMA = Math.fma(sp.emaBeta2, sp.backMA, newMA);
      sp.backMA = sp.cur_outReal;
      sp.cur_outReal = newMA;
   }
   private static void efiRareStepImpl( EfiStream sp, double inClose, double inVolume )
   {
      double force;
      force = (inClose - sp.prevClose) * inVolume;
      sp.prevClose = inClose;
      sp.cur_outReal = force;
   }
   private RetCode efiOpenImpl( EfiStream sp, double inClose[], double inVolume[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int historyLen = inClose.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inVolume.length != inClose.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 13;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == 1 ) {
         double prevMA = 0;
         double emaBeta2 = 0;
         double backMA = 0;
         double emaK = 0;
         double held = 0;
         double emaBackK = 0;
         double emaBeta = 0;
         double tempReal = 0;
         double tempK = 0;
         double newMA = 0;
         double prevClose;
         double force = 0;
         int i = 0;
         int today;
         int outIdx;
         int lookbackTotal;
         /* Alexander Elder's Force Index (Trading for a Living, 1993): the one-bar
          * close-to-close move weighted by that bar's volume, then smoothed with an
          * EMA. Elder's 2-period reading is the short-term form and 13 the
          * intermediate-term one -- that is the parameter, not a second formula.
          *
          *    force[t] = ( close[t] - close[t-1] ) * volume[t]
          *    EFI      = EMA( force, optInTimePeriod )
          *
          * The arithmetic below is ema.c's with inReal[t] replaced by force[t], kept
          * in exactly that shape on purpose: the seed accumulates from 0.0 in the
          * same order, and the step is ema.c's. That order IS the
          * bit-exactness contract against the composed reference
          * in test_composite.c -- MOM, then MULT, then EMA -- so do not
          * tidy it. TRIX carries the same warning.
          *
          * Nothing on the data path divides by an input, so issue #112 is satisfied
          * structurally: a flat close gives force exactly 0.0 and output exactly
          * 0.0, and zero volume likewise. The only division is by the period, a
          * positive integer parameter.
          *
          * prevClose is carried in a scalar rather than re-read from inClose[t-1]
          * because the C API allows outReal to alias an input: at bar t the slot
          * holding close[t-1] may already have been overwritten by the output
          * written a bar earlier. cmou.c carries its trailing value for the same
          * reason.
          */
         /* Identify the minimum number of price bar needed
          * to calculate at least one output.
          */
         lookbackTotal = efiLookback(optInTimePeriod);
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
         /* No smoothing at a period of 1: the output is the raw Force Index.
          * Explicit because the recursion, at a beta of 0.0, does
          * not keep the sign of a -0.0 force: a down bar on zero volume.
          */
         outBegIdx.value = startIdx;
         outIdx = 0;
         today = startIdx;
         prevClose = inClose[today - 1];
         while( today <= endIdx ) {
            force = (inClose[today] - prevClose) * inVolume[today];
            prevClose = inClose[today];
            outReal[outIdx * outStride] = force;
            outIdx = outIdx + 1;
            today = today + 1;
         }
         outNBElement.value = outIdx;
         /* Capture the live batch state into the handle. */
         sp.prevClose = prevClose;
         sp.emaBeta2 = emaBeta2;
         sp.backMA = backMA;
         sp.emaK = emaK;
         sp.held = held;
         sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
         return RetCode.SUCCESS;
      } else {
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
         double prevClose;
         double force = 0;
         int i = 0;
         int today;
         int outIdx;
         int lookbackTotal;
         /* Alexander Elder's Force Index (Trading for a Living, 1993): the one-bar
          * close-to-close move weighted by that bar's volume, then smoothed with an
          * EMA. Elder's 2-period reading is the short-term form and 13 the
          * intermediate-term one -- that is the parameter, not a second formula.
          *
          *    force[t] = ( close[t] - close[t-1] ) * volume[t]
          *    EFI      = EMA( force, optInTimePeriod )
          *
          * The arithmetic below is ema.c's with inReal[t] replaced by force[t], kept
          * in exactly that shape on purpose: the seed accumulates from 0.0 in the
          * same order, and the step is ema.c's. That order IS the
          * bit-exactness contract against the composed reference
          * in test_composite.c -- MOM, then MULT, then EMA -- so do not
          * tidy it. TRIX carries the same warning.
          *
          * Nothing on the data path divides by an input, so issue #112 is satisfied
          * structurally: a flat close gives force exactly 0.0 and output exactly
          * 0.0, and zero volume likewise. The only division is by the period, a
          * positive integer parameter.
          *
          * prevClose is carried in a scalar rather than re-read from inClose[t-1]
          * because the C API allows outReal to alias an input: at bar t the slot
          * holding close[t-1] may already have been overwritten by the output
          * written a bar earlier. cmou.c carries its trailing value for the same
          * reason.
          */
         /* Identify the minimum number of price bar needed
          * to calculate at least one output.
          */
         lookbackTotal = efiLookback(optInTimePeriod);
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
         /* No smoothing at a period of 1: the output is the raw Force Index.
          * Explicit because the recursion, at a beta of 0.0, does
          * not keep the sign of a -0.0 force: a down bar on zero volume.
          */
         emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
         emaBeta2 = emaBeta * emaBeta;
         emaBackK = 1.0 - emaBeta2;
         emaK = emaBackK / (1.0 + emaBeta);
         emaBackK = emaBackK - emaK;
         outBegIdx.value = startIdx;
         if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
            prevClose = inClose[0];
            force = (inClose[1] - prevClose) * inVolume[1];
            prevClose = inClose[1];
            prevMA = force;
            today = 2;
         } else {
            /* The first EMA value is a simple average of the first 'period' force
             * values; it then seeds the recursion. This is ema.c's seeding applied
             * to the force series rather than to the input array.
             */
            today = startIdx - lookbackTotal + 1;
            prevClose = inClose[today - 1];
            i = optInTimePeriod;
            tempReal = 0.0;
            while( i-- > 0 ) {
               force = (inClose[today] - prevClose) * inVolume[today];
               prevClose = inClose[today];
               tempReal += force;
               today = today + 1;
            }
            prevMA = tempReal / optInTimePeriod;
         }
         held = emaBeta * prevMA;
         /* 0, taken from emaBeta: Go hands out registers by what is still in use
          * here, and a plain 0.0 has the paired loop swap its two sums every pass.
          */
         backMA = emaBeta * 0.0;
         while( today <= startIdx ) {
            tempReal = (inClose[today] - prevClose) * inVolume[today];
            prevClose = inClose[today];
            tempK = emaK * tempReal;
            newMA = held + tempK;
            held = emaBackK * tempReal;
            newMA = Math.fma(emaBeta2, backMA, newMA);
            backMA = prevMA;
            prevMA = newMA;
            today = today + 1;
         }
         outReal[0 * outStride] = prevMA;
         outIdx = 1;
         while( today <= endIdx ) {
            tempReal = (inClose[today] - prevClose) * inVolume[today];
            prevClose = inClose[today];
            tempK = emaK * tempReal;
            newMA = held + tempK;
            held = emaBackK * tempReal;
            newMA = Math.fma(emaBeta2, backMA, newMA);
            backMA = prevMA;
            prevMA = newMA;
            outReal[outIdx * outStride] = prevMA;
            outIdx = outIdx + 1;
            today = today + 1;
         }
         outNBElement.value = outIdx;
         /* Capture the live batch state into the handle. */
         sp.prevClose = prevClose;
         sp.emaBeta2 = emaBeta2;
         sp.backMA = backMA;
         sp.emaK = emaK;
         sp.held = held;
         sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
         return RetCode.SUCCESS;
      }
   }
   /* efiOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   EfiStream efiOpenAndFillInternal( double inClose[], double inVolume[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      EfiStream sp = new EfiStream();
      RetCode retCode = efiOpenImpl(sp, inClose, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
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
         throw insufficientHistory("EFI openAndFill", inClose.length, startIdx, efiLookback(optInTimePeriod));
      }
      throw streamFailure("EFI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind efiOpen (composition seam). */
   EfiStream efiOpenInternal( double inClose[], double inVolume[], int startIdx, int optInTimePeriod )
   {
      EfiStream sp = new EfiStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = efiOpenImpl(sp, inClose, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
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
         throw insufficientHistory("EFI open", inClose.length, startIdx, efiLookback(optInTimePeriod));
      }
      throw streamFailure("EFI open", retCode);
   }
   /**
    * Open a live EFI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#efi} at that bar.
    * <p>The history must hold at least {@code efiLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public EfiStream efiOpen( double inClose[], double inVolume[], int optInTimePeriod )
   {
      requireArgument("EFI open", "inClose", inClose);
      requireHistory("EFI open", inClose.length);
      requireArgument("EFI open", "inVolume", inVolume);
      requireHistoryLength("EFI open", "inVolume", inVolume.length, inClose.length);
      return efiOpenInternal(inClose, inVolume, 0, optInTimePeriod);
   }
   /**
    * {@link Core#efiOpen} that also fills the output array(s) bit-identically
    * to {@link Core#efi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link EfiStream#outRange()}.
    */
   public EfiStream efiOpenAndFill( double inClose[], double inVolume[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("EFI openAndFill", "inClose", inClose);
      requireHistory("EFI openAndFill", inClose.length);
      requireArgument("EFI openAndFill", "inVolume", inVolume);
      int guardOutLen = openFillCount("EFI openAndFill", inClose.length, efiLookback(optInTimePeriod));
      requireHistoryLength("EFI openAndFill", "inVolume", inVolume.length, inClose.length);
      requireLength("EFI openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inClose || outReal == inVolume ) {
         throw streamFailure("EFI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return efiOpenAndFillInternal(inClose, inVolume, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
