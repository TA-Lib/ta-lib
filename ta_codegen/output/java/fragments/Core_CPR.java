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
 *  112826 MF,CC  First version (#626).
 */

   /**
    * Number of leading input bars {@link Core#cpr} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int cprLookback( )
   {
      return 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#cpr}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int cprDisplayShift( int outputIdx )
   {
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode cprImpl( int startIdx,
                    int endIdx,
                    double inHigh[],
                    double inLow[],
                    double inClose[],
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outRealUpperBand[],
                    double outRealMiddleBand[],
                    double outRealLowerBand[] )
   {
      int i = 0;
      int outIdx = 0;
      double h = 0;
      double l = 0;
      double c = 0;
      double p = 0;
      double bc = 0;
      double tc = 0;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      if( startIdx < 1 ) {
         startIdx = 1;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      for( i = startIdx; i <= endIdx; i += 1 ) {
         /* Read all three inputs before any store: an output may alias an input,
          * and at startIdx 1 the slot written is the slot read.
          */
         h = inHigh[i - 1];
         l = inLow[i - 1];
         c = inClose[i - 1];
         p = (h + l + c) / 3.0;
         bc = (h + l) / 2.0;
         tc = p - bc + p;
         outRealMiddleBand[outIdx] = p;
         if( tc < bc ) {
            outRealUpperBand[outIdx] = bc;
            outRealLowerBand[outIdx] = tc;
         } else {
            outRealUpperBand[outIdx] = tc;
            outRealLowerBand[outIdx] = bc;
         }
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode cprImpl( int startIdx,
                    int endIdx,
                    float inHigh[],
                    float inLow[],
                    float inClose[],
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outRealUpperBand[],
                    double outRealMiddleBand[],
                    double outRealLowerBand[] )
   {
      int i = 0;
      int outIdx = 0;
      double h = 0;
      double l = 0;
      double c = 0;
      double p = 0;
      double bc = 0;
      double tc = 0;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      if( startIdx < 1 ) {
         startIdx = 1;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      for( i = startIdx; i <= endIdx; i += 1 ) {
         h = (double)inHigh[i - 1];
         l = (double)inLow[i - 1];
         c = (double)inClose[i - 1];
         p = (h + l + c) / 3.0;
         bc = (h + l) / 2.0;
         tc = p - bc + p;
         outRealMiddleBand[outIdx] = p;
         if( tc < bc ) {
            outRealUpperBand[outIdx] = bc;
            outRealLowerBand[outIdx] = tc;
         } else {
            outRealUpperBand[outIdx] = tc;
            outRealLowerBand[outIdx] = bc;
         }
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Central Pivot Range: a central pivot and two lines straddling it, computed
    * from the previous bar's high, low and close and held for the current bar.
    * The distance between the outer lines is the reading: an unusually narrow
    * range tends to precede a trending bar, an unusually wide one a rangebound
    * bar.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/cpr">ta-lib.org/functions/cpr</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The levels come from the previous bar, so the bars fed in set the period of the range: daily bars give the daily range drawn over an intraday session, weekly bars the weekly one.</li>
    * <li>The two outer lines are the midpoint of the previous bar's high and low, and that midpoint mirrored across the pivot. The mirrored line is the higher one when the previous close is above the midpoint and the lower one when it is below, so the outputs are ordered at every bar: the upper output is always the higher line. Ochoa labels the levels the same way.</li>
    * <li>The first bar produces no value because it has no previous bar.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#cprLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param outRealUpperBand The higher of the two outer lines. Must hold at
    *        least {@code endIdx - max(startIdx, cprLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outRealMiddleBand The central pivot. Must hold at least
    *        {@code endIdx - max(startIdx, cprLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outRealLowerBand The lower of the two outer lines. Must hold at
    *        least {@code endIdx - max(startIdx, cprLookback(...)) + 1} values, and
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
    * @see Core#typprice
    * @see Core#medprice
    * @see Core#donchian
    */
   public OutRange cpr( int startIdx,
                        int endIdx,
                        double inHigh[],
                        double inLow[],
                        double inClose[],
                        double outRealUpperBand[],
                        double outRealMiddleBand[],
                        double outRealLowerBand[] )
   {
      requireIndexRange("CPR", startIdx, endIdx);
      int guardStart = clampedStart("CPR", startIdx, cprLookback());
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("CPR", "inHigh", inHigh, guardInLen);
      requireLength("CPR", "inLow", inLow, guardInLen);
      requireLength("CPR", "inClose", inClose, guardInLen);
      requireLength("CPR", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("CPR", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("CPR", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = cprImpl(startIdx, endIdx, inHigh, inLow, inClose, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("CPR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Central Pivot Range: a central pivot and two lines straddling it, computed
    * from the previous bar's high, low and close and held for the current bar.
    * The distance between the outer lines is the reading: an unusually narrow
    * range tends to precede a trending bar, an unusually wide one a rangebound
    * bar.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/cpr">ta-lib.org/functions/cpr</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The levels come from the previous bar, so the bars fed in set the period of the range: daily bars give the daily range drawn over an intraday session, weekly bars the weekly one.</li>
    * <li>The two outer lines are the midpoint of the previous bar's high and low, and that midpoint mirrored across the pivot. The mirrored line is the higher one when the previous close is above the midpoint and the lower one when it is below, so the outputs are ordered at every bar: the upper output is always the higher line. Ochoa labels the levels the same way.</li>
    * <li>The first bar produces no value because it has no previous bar.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#cprLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param outRealUpperBand The higher of the two outer lines. Must hold at
    *        least {@code endIdx - max(startIdx, cprLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outRealMiddleBand The central pivot. Must hold at least
    *        {@code endIdx - max(startIdx, cprLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outRealLowerBand The lower of the two outer lines. Must hold at
    *        least {@code endIdx - max(startIdx, cprLookback(...)) + 1} values, and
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
    * @see Core#typprice
    * @see Core#medprice
    * @see Core#donchian
    */
   public OutRange cpr( int startIdx,
                        int endIdx,
                        float inHigh[],
                        float inLow[],
                        float inClose[],
                        double outRealUpperBand[],
                        double outRealMiddleBand[],
                        double outRealLowerBand[] )
   {
      requireIndexRange("CPR", startIdx, endIdx);
      int guardStart = clampedStart("CPR", startIdx, cprLookback());
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("CPR", "inHigh", inHigh, guardInLen);
      requireLength("CPR", "inLow", inLow, guardInLen);
      requireLength("CPR", "inClose", inClose, guardInLen);
      requireLength("CPR", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("CPR", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("CPR", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = cprImpl(startIdx, endIdx, inHigh, inLow, inClose, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("CPR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live CPR stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#cpr} over the same series.
    * Open with {@link Core#cprOpen}; there is no close — the handle is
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
   public static final class CprStream {
      private Core core;
      private double lag1_inHigh;
      private double lag1_inLow;
      private double lag1_inClose;
      private double cur_outRealUpperBand;
      private double cur_outRealMiddleBand;
      private double cur_outRealLowerBand;
      private int outRangeBegIdx;
      private int outRangeCount;

      private CprStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#cpr} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(CprOut)} keeps answering the previous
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
            throw failure("CPR advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private CprStream( CprStream other ) {
         this.core = other.core;
         this.lag1_inHigh = other.lag1_inHigh;
         this.lag1_inLow = other.lag1_inLow;
         this.lag1_inClose = other.lag1_inClose;
         this.cur_outRealUpperBand = other.cur_outRealUpperBand;
         this.cur_outRealMiddleBand = other.cur_outRealMiddleBand;
         this.cur_outRealLowerBand = other.cur_outRealLowerBand;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(CprOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, double inClose, CprOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("CPR update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("CPR update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("CPR update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         core.cprStepImpl(this, inHigh, inLow, inClose);
         this.outRangeCount++;
         out.realUpperBand = this.cur_outRealUpperBand;
         out.realMiddleBand = this.cur_outRealMiddleBand;
         out.realLowerBand = this.cur_outRealLowerBand;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, double inClose, CprOut out ) {
         requireArgument("CPR peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("CPR peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         CprStream sp = this;
         double h = 0.0;
         double l = 0.0;
         double c = 0.0;
         double p = 0.0;
         double bc = 0.0;
         double tc = 0.0;
         double cur_outRealLowerBand = 0.0;
         double cur_outRealMiddleBand = 0.0;
         double cur_outRealUpperBand = 0.0;
         /* Read all three inputs before any store: an output may alias an input,
          * and at startIdx 1 the slot written is the slot read.
          */
         h = sp.lag1_inHigh;
         l = sp.lag1_inLow;
         c = sp.lag1_inClose;
         p = (h + l + c) / 3.0;
         bc = (h + l) / 2.0;
         tc = p - bc + p;
         cur_outRealMiddleBand = p;
         if( tc < bc ) {
            cur_outRealUpperBand = bc;
            cur_outRealLowerBand = tc;
         } else {
            cur_outRealUpperBand = tc;
            cur_outRealLowerBand = bc;
         }
         out.realUpperBand = cur_outRealUpperBand;
         out.realMiddleBand = cur_outRealMiddleBand;
         out.realLowerBand = cur_outRealLowerBand;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( CprOut out ) {
         requireArgument("CPR value", "out", out);
         out.realUpperBand = this.cur_outRealUpperBand;
         out.realMiddleBand = this.cur_outRealMiddleBand;
         out.realLowerBand = this.cur_outRealLowerBand;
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
      public CprStream clone() {
         return new CprStream(this);
      }
   }

   /**
    * The outputs of one CPR bar, written by the stream into an object the
    * CALLER owns. Allocate one and reuse it: {@code update}, {@code peek}
    * and {@code value} overwrite its fields, so the sink itself costs
    * nothing per bar.
    *
    * <p><b>Its contents are only valid until the next call that writes it.</b>
    * It is a mutable buffer, not a reading: a reference kept past that call,
    * or one put in a collection, sees the value change underneath it. Copy the
    * fields out if the reading has to outlive the call.
    *
    * <p>Deliberately no {@code equals} or {@code hashCode}: a mutable type
    * with value equality breaks the {@code HashMap}/{@code HashSet}
    * invariant the moment a reused instance becomes a key. Compare the fields.
    */
   public static final class CprOut {
      /** The higher of the two outer lines. */
      public double realUpperBand;
      /** The central pivot. */
      public double realMiddleBand;
      /** The lower of the two outer lines. */
      public double realLowerBand;
   }
   private void cprStepImpl( CprStream sp, double inHigh, double inLow, double inClose )
   {
      double h = 0.0;
      double l = 0.0;
      double c = 0.0;
      double p = 0.0;
      double bc = 0.0;
      double tc = 0.0;
      /* Read all three inputs before any store: an output may alias an input,
       * and at startIdx 1 the slot written is the slot read.
       */
      h = sp.lag1_inHigh;
      l = sp.lag1_inLow;
      c = sp.lag1_inClose;
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      sp.cur_outRealMiddleBand = p;
      if( tc < bc ) {
         sp.cur_outRealUpperBand = bc;
         sp.cur_outRealLowerBand = tc;
      } else {
         sp.cur_outRealUpperBand = tc;
         sp.cur_outRealLowerBand = bc;
      }
      sp.lag1_inHigh = inHigh;
      sp.lag1_inLow = inLow;
      sp.lag1_inClose = inClose;
   }
   private RetCode cprOpenImpl( CprStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[], int outStride )
   {
      int i = 0;
      int outIdx = 0;
      double h = 0;
      double l = 0;
      double c = 0;
      double p = 0;
      double bc = 0;
      double tc = 0;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length || inClose.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( startIdx < 1 ) {
         startIdx = 1;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      for( i = startIdx; i <= endIdx; i += 1 ) {
         /* Read all three inputs before any store: an output may alias an input,
          * and at startIdx 1 the slot written is the slot read.
          */
         h = inHigh[i - 1];
         l = inLow[i - 1];
         c = inClose[i - 1];
         p = (h + l + c) / 3.0;
         bc = (h + l) / 2.0;
         tc = p - bc + p;
         outRealMiddleBand[outIdx * outStride] = p;
         if( tc < bc ) {
            outRealUpperBand[outIdx * outStride] = bc;
            outRealLowerBand[outIdx * outStride] = tc;
         } else {
            outRealUpperBand[outIdx * outStride] = tc;
            outRealLowerBand[outIdx * outStride] = bc;
         }
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      sp.lag1_inHigh = inHigh[historyLen - 1];
      sp.lag1_inLow = inLow[historyLen - 1];
      sp.lag1_inClose = inClose[historyLen - 1];
      sp.cur_outRealUpperBand = outRealUpperBand[(outNBElement.value - 1) * outStride];
      sp.cur_outRealMiddleBand = outRealMiddleBand[(outNBElement.value - 1) * outStride];
      sp.cur_outRealLowerBand = outRealLowerBand[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* cprOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   CprStream cprOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      CprStream sp = new CprStream(this);
      RetCode retCode = cprOpenImpl(sp, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("CPR openAndFill", inHigh.length, startIdx, cprLookback());
      }
      throw streamFailure("CPR openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind cprOpen (composition seam). */
   CprStream cprOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx )
   {
      CprStream sp = new CprStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outRealUpperBand = new double[1];
      double[] sink_outRealMiddleBand = new double[1];
      double[] sink_outRealLowerBand = new double[1];
      RetCode retCode = cprOpenImpl(sp, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("CPR open", inHigh.length, startIdx, cprLookback());
      }
      throw streamFailure("CPR open", retCode);
   }
   /**
    * Open a live CPR stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#cpr} at that bar.
    * <p>The history must hold at least {@code cprLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public CprStream cprOpen( double inHigh[], double inLow[], double inClose[] )
   {
      requireArgument("CPR open", "inHigh", inHigh);
      requireHistory("CPR open", inHigh.length);
      requireArgument("CPR open", "inLow", inLow);
      requireArgument("CPR open", "inClose", inClose);
      requireHistoryLength("CPR open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("CPR open", "inClose", inClose.length, inHigh.length);
      return cprOpenInternal(inHigh, inLow, inClose, 0);
   }
   /**
    * {@link Core#cprOpen} that also fills the output array(s) bit-identically
    * to {@link Core#cpr} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link CprStream#outRange()}.
    */
   public CprStream cprOpenAndFill( double inHigh[], double inLow[], double inClose[], double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      requireArgument("CPR openAndFill", "inHigh", inHigh);
      requireHistory("CPR openAndFill", inHigh.length);
      requireArgument("CPR openAndFill", "inLow", inLow);
      requireArgument("CPR openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("CPR openAndFill", inHigh.length, cprLookback());
      requireHistoryLength("CPR openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("CPR openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("CPR openAndFill", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("CPR openAndFill", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("CPR openAndFill", "outRealLowerBand", outRealLowerBand, guardOutLen);
      if( (Object)outRealUpperBand == (Object)inHigh || (Object)outRealUpperBand == (Object)inLow || (Object)outRealUpperBand == (Object)inClose || (Object)outRealMiddleBand == (Object)inHigh || (Object)outRealMiddleBand == (Object)inLow || (Object)outRealMiddleBand == (Object)inClose || (Object)outRealLowerBand == (Object)inHigh || (Object)outRealLowerBand == (Object)inLow || (Object)outRealLowerBand == (Object)inClose || (Object)outRealUpperBand == (Object)outRealMiddleBand || (Object)outRealUpperBand == (Object)outRealLowerBand || (Object)outRealMiddleBand == (Object)outRealLowerBand ) {
         throw streamFailure("CPR openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return cprOpenAndFillInternal(inHigh, inLow, inClose, 0, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
   }
