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
 *  122226 MF,CC  First version (issue #749).
 */

   /**
    * Number of leading input bars {@link Core#lrsi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    * <p>This function is recursive, so the result also includes this
    * {@code Core}'s unstable-period setting — which is why it is an instance
    * method.
    *
    * @param optInGamma Damping factor: a larger value is smoother and slower.
    *        For a platform that takes {@code alpha}, pass {@code 1 - alpha} (default
    *        0.5; range 0..0.99; {@link Core#REAL_DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int lrsiLookback( double optInGamma )
   {
      if( optInGamma == REAL_DEFAULT ) {
         optInGamma = 5e-1;
      } else if( !(optInGamma >= 0e0 && optInGamma <= 9.9e-1) ) {
         return -1;
      }
      int count4;
      int count8;
      /* No memory beyond the three bars of the structural lookback. */
      if( optInGamma == 0.0 ) {
         return 3 + this.unstableCount(FuncUnstId.LRSI.ordinal(), 0, 0) ;
      }
      /* The four taps share the pole gamma, 1/-ln(gamma) bars per e-fold, taken as
       * (1+gamma)/(2*(1-gamma)), which is never less. Stepped together they leave
       * gamma^age times a cubic of the age; 13 e-folds cover the worst cubic up to
       * K = 37 (rules_check.py). It bounds the taps, not their ratio.
       */
      count4 = (int)Math.ceil(23.0 * (1.0 + optInGamma) / (2.0 * (1.0 - optInGamma)));
      count8 = (int)Math.ceil(32.0 * (1.0 + optInGamma) / (2.0 * (1.0 - optInGamma)));
      /* 3: at gamma 0 the taps are the last four inputs. */
      return 3 + this.unstableCount(FuncUnstId.LRSI.ordinal(), count4, count8) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#lrsi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInGamma Damping factor: a larger value is smoother and slower.
    *        For a platform that takes {@code alpha}, pass {@code 1 - alpha} (default
    *        0.5; range 0..0.99; {@link Core#REAL_DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int lrsiDisplayShift( double optInGamma, int outputIdx )
   {
      if( lrsiLookback( optInGamma ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode lrsiImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     double optInGamma,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double x0;
      double l0;
      double l1;
      double l2;
      double l3;
      double prevL0;
      double pole;
      double prevL1;
      double oneMinusPole;
      double prevL2;
      double prevL3;
      double d0;
      double d1;
      double d2;
      double net;
      double total;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInGamma == REAL_DEFAULT ) {
         optInGamma = 5e-1;
      } else if( !(optInGamma >= 0e0 && optInGamma <= 9.9e-1) ) {
         return RetCode.BAD_PARAM;
      }
      /* prevL0, prevL1 and prevL2 are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = lrsiLookback(optInGamma);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      /* A local, not optInGamma, in the loops: its products are what fuses. */
      pole = optInGamma;
      oneMinusPole = 1.0 - pole;
      /* Seed: the steady state of a constant input equal to the first bar. */
      today = startIdx - lookbackTotal;
      prevL0 = inReal[today];
      prevL1 = prevL0;
      prevL2 = prevL0;
      prevL3 = prevL0;
      today += 1;
      i = lookbackTotal - 1;
      while( i != 0 ) {
         x0 = inReal[today];
         l0 = Math.fma(pole, prevL0 - x0, x0);
         l1 = Math.fma(pole, prevL1 - l0, prevL0);
         l2 = Math.fma(pole, prevL2 - l1, prevL1);
         l3 = Math.fma(pole, prevL3 - l2, prevL2);
         prevL0 = l0;
         prevL1 = l1;
         prevL2 = l2;
         prevL3 = l3;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* Each tap in two operations: g*(own previous - l) + previous of the tap
          * before is the formula's three terms, and exact on a constant input.
          */
         x0 = inReal[today];
         l0 = Math.fma(pole, prevL0 - x0, x0);
         l1 = Math.fma(pole, prevL1 - l0, prevL0);
         l2 = Math.fma(pole, prevL2 - l1, prevL1);
         l3 = Math.fma(pole, prevL3 - l2, prevL2);
         prevL0 = l0;
         prevL1 = l1;
         prevL2 = l2;
         prevL3 = l3;
         /* CU/(CU + CD) without a branch: total = CU + CD and net = CU - CD.
          * Keep both sums in the same order: |net| <= total then holds after
          * rounding too, so the output stays in [0, 1] and is exactly 0 or 1 when
          * the three differences share a sign.
          */
         d0 = l0 - l1;
         d1 = l1 - l2;
         d2 = l2 - l3;
         net = d0 + d1 + d2;
         total = Math.abs(d0) + Math.abs(d1) + Math.abs(d2);
         /* On a flat input the taps come to rest up to about 1/(1 - gamma) rounding
          * errors apart, so the band has to widen by that factor.
          */
         if( !(Math.abs(total * oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3))) ) {
            outReal[outIdx] = 0.5 * (net / total + 1.0);
         } else {
            outReal[outIdx] = 0.5;
         }
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode lrsiImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     double optInGamma,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double x0;
      double l0;
      double l1;
      double l2;
      double l3;
      double prevL0;
      double pole;
      double prevL1;
      double oneMinusPole;
      double prevL2;
      double prevL3;
      double d0;
      double d1;
      double d2;
      double net;
      double total;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInGamma == REAL_DEFAULT ) {
         optInGamma = 5e-1;
      } else if( !(optInGamma >= 0e0 && optInGamma <= 9.9e-1) ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = lrsiLookback(optInGamma);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      pole = optInGamma;
      oneMinusPole = 1.0 - pole;
      today = startIdx - lookbackTotal;
      prevL0 = (double)inReal[today];
      prevL1 = prevL0;
      prevL2 = prevL0;
      prevL3 = prevL0;
      today += 1;
      i = lookbackTotal - 1;
      while( i != 0 ) {
         x0 = (double)inReal[today];
         l0 = Math.fma(pole, prevL0 - x0, x0);
         l1 = Math.fma(pole, prevL1 - l0, prevL0);
         l2 = Math.fma(pole, prevL2 - l1, prevL1);
         l3 = Math.fma(pole, prevL3 - l2, prevL2);
         prevL0 = l0;
         prevL1 = l1;
         prevL2 = l2;
         prevL3 = l3;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         x0 = (double)inReal[today];
         l0 = Math.fma(pole, prevL0 - x0, x0);
         l1 = Math.fma(pole, prevL1 - l0, prevL0);
         l2 = Math.fma(pole, prevL2 - l1, prevL1);
         l3 = Math.fma(pole, prevL3 - l2, prevL2);
         prevL0 = l0;
         prevL1 = l1;
         prevL2 = l2;
         prevL3 = l3;
         d0 = l0 - l1;
         d1 = l1 - l2;
         d2 = l2 - l3;
         net = d0 + d1 + d2;
         total = Math.abs(d0) + Math.abs(d1) + Math.abs(d2);
         if( !(Math.abs(total * oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3))) ) {
            outReal[outIdx] = 0.5 * (net / total + 1.0);
         } else {
            outReal[outIdx] = 0.5;
         }
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * John Ehlers' Laguerre RSI: an RSI taken across the four taps of a Laguerre
    * filter instead of across a window of closes. It moves quickly between its
    * two extremes. Read it from 0 to 1. Ehlers' signal lines are 0.2 and 0.8:
    * he buys on a cross back over 0.2 and sells on a cross back under 0.8. It
    * stays at exactly 1 or 0 while the four taps are in order, which a steady
    * move causes, sooner the smaller the damping factor.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/lrsi">ta-lib.org/functions/lrsi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Ehlers starts the taps at 0, which makes the first values depend on the price level. Here they start at the first price.</li>
    * <li>Ehlers' listing keeps the previous value when {@code CU + CD} is 0.</li>
    * <li>Multiply by 100 to compare with a chart scaled from 0 to 100.</li>
    * <li>At a damping factor of 0 there is no smoothing: the output is the sum of the rises over the sum of all moves, across the last three price changes.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#lrsiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to measure; Ehlers uses the close.
    * @param optInGamma Damping factor: a larger value is smoother and slower.
    *        For a platform that takes {@code alpha}, pass {@code 1 - alpha} (default
    *        0.5; range 0..0.99; {@link Core#REAL_DEFAULT} selects the default).
    * @param outReal The Laguerre RSI, from 0 to 1. Must hold at least
    *        {@code endIdx - max(startIdx, lrsiLookback(...)) + 1} values, and never be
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
    * @see Core#rsi
    * @see Core#stochrsi
    * @see Core#crsi
    * @see Core#fisher
    */
   public OutRange lrsi( int startIdx,
                         int endIdx,
                         double inReal[],
                         double optInGamma,
                         double outReal[] )
   {
      requireIndexRange("LRSI", startIdx, endIdx);
      int guardStart = clampedStart("LRSI", startIdx, lrsiLookback(optInGamma));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("LRSI", "inReal", inReal, guardInLen);
      requireLength("LRSI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = lrsiImpl(startIdx, endIdx, inReal, optInGamma, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("LRSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * John Ehlers' Laguerre RSI: an RSI taken across the four taps of a Laguerre
    * filter instead of across a window of closes. It moves quickly between its
    * two extremes. Read it from 0 to 1. Ehlers' signal lines are 0.2 and 0.8:
    * he buys on a cross back over 0.2 and sells on a cross back under 0.8. It
    * stays at exactly 1 or 0 while the four taps are in order, which a steady
    * move causes, sooner the smaller the damping factor.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/lrsi">ta-lib.org/functions/lrsi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Ehlers starts the taps at 0, which makes the first values depend on the price level. Here they start at the first price.</li>
    * <li>Ehlers' listing keeps the previous value when {@code CU + CD} is 0.</li>
    * <li>Multiply by 100 to compare with a chart scaled from 0 to 100.</li>
    * <li>At a damping factor of 0 there is no smoothing: the output is the sum of the rises over the sum of all moves, across the last three price changes.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#lrsiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal The series to measure; Ehlers uses the close.
    * @param optInGamma Damping factor: a larger value is smoother and slower.
    *        For a platform that takes {@code alpha}, pass {@code 1 - alpha} (default
    *        0.5; range 0..0.99; {@link Core#REAL_DEFAULT} selects the default).
    * @param outReal The Laguerre RSI, from 0 to 1. Must hold at least
    *        {@code endIdx - max(startIdx, lrsiLookback(...)) + 1} values, and never be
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
    * @see Core#rsi
    * @see Core#stochrsi
    * @see Core#crsi
    * @see Core#fisher
    */
   public OutRange lrsi( int startIdx,
                         int endIdx,
                         float inReal[],
                         double optInGamma,
                         double outReal[] )
   {
      requireIndexRange("LRSI", startIdx, endIdx);
      int guardStart = clampedStart("LRSI", startIdx, lrsiLookback(optInGamma));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("LRSI", "inReal", inReal, guardInLen);
      requireLength("LRSI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = lrsiImpl(startIdx, endIdx, inReal, optInGamma, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("LRSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live LRSI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#lrsi} over the same series.
    * Open with {@link Core#lrsiOpen}; there is no close — the handle is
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
   public static final class LrsiStream {
      private Core core;
      private double optInGamma;
      private double prevL0;
      private double pole;
      private double prevL1;
      private double oneMinusPole;
      private double prevL2;
      private double prevL3;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private LrsiStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#lrsi} reports over the same bars: the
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
            throw failure("LRSI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private LrsiStream( LrsiStream other ) {
         this.core = other.core;
         this.optInGamma = other.optInGamma;
         this.prevL0 = other.prevL0;
         this.pole = other.pole;
         this.prevL1 = other.prevL1;
         this.oneMinusPole = other.oneMinusPole;
         this.prevL2 = other.prevL2;
         this.prevL3 = other.prevL3;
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
            throw failure("LRSI update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("LRSI update", "inReal");
         core.lrsiStepImpl(this, inReal);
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
            throw nonFiniteBar("LRSI peek", "inReal");
         LrsiStream sp = this;
         double x0;
         double l0;
         double l1;
         double l2;
         double l3;
         double d0;
         double d1;
         double d2;
         double net;
         double total;
         double cur_outReal;
         double prevL0 = sp.prevL0;
         double prevL1 = sp.prevL1;
         double prevL2 = sp.prevL2;
         double prevL3 = sp.prevL3;
         /* Each tap in two operations: g*(own previous - l) + previous of the tap
          * before is the formula's three terms, and exact on a constant input.
          */
         x0 = inReal;
         l0 = Math.fma(sp.pole, prevL0 - x0, x0);
         l1 = Math.fma(sp.pole, prevL1 - l0, prevL0);
         l2 = Math.fma(sp.pole, prevL2 - l1, prevL1);
         l3 = Math.fma(sp.pole, prevL3 - l2, prevL2);
         /* CU/(CU + CD) without a branch: total = CU + CD and net = CU - CD.
          * Keep both sums in the same order: |net| <= total then holds after
          * rounding too, so the output stays in [0, 1] and is exactly 0 or 1 when
          * the three differences share a sign.
          */
         d0 = l0 - l1;
         d1 = l1 - l2;
         d2 = l2 - l3;
         net = d0 + d1 + d2;
         total = Math.abs(d0) + Math.abs(d1) + Math.abs(d2);
         /* On a flat input the taps come to rest up to about 1/(1 - gamma) rounding
          * errors apart, so the band has to widen by that factor.
          */
         if( !(Math.abs(total * sp.oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3))) ) {
            cur_outReal = 0.5 * (net / total + 1.0);
         } else {
            cur_outReal = 0.5;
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
      public LrsiStream clone() {
         return new LrsiStream(this);
      }
   }
   private void lrsiStepImpl( LrsiStream sp, double inReal )
   {
      double x0;
      double l0;
      double l1;
      double l2;
      double l3;
      double d0;
      double d1;
      double d2;
      double net;
      double total;
      /* Each tap in two operations: g*(own previous - l) + previous of the tap
       * before is the formula's three terms, and exact on a constant input.
       */
      x0 = inReal;
      l0 = Math.fma(sp.pole, sp.prevL0 - x0, x0);
      l1 = Math.fma(sp.pole, sp.prevL1 - l0, sp.prevL0);
      l2 = Math.fma(sp.pole, sp.prevL2 - l1, sp.prevL1);
      l3 = Math.fma(sp.pole, sp.prevL3 - l2, sp.prevL2);
      sp.prevL0 = l0;
      sp.prevL1 = l1;
      sp.prevL2 = l2;
      sp.prevL3 = l3;
      /* CU/(CU + CD) without a branch: total = CU + CD and net = CU - CD.
       * Keep both sums in the same order: |net| <= total then holds after
       * rounding too, so the output stays in [0, 1] and is exactly 0 or 1 when
       * the three differences share a sign.
       */
      d0 = l0 - l1;
      d1 = l1 - l2;
      d2 = l2 - l3;
      net = d0 + d1 + d2;
      total = Math.abs(d0) + Math.abs(d1) + Math.abs(d2);
      /* On a flat input the taps come to rest up to about 1/(1 - gamma) rounding
       * errors apart, so the band has to widen by that factor.
       */
      if( !(Math.abs(total * sp.oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3))) ) {
         sp.cur_outReal = 0.5 * (net / total + 1.0);
      } else {
         sp.cur_outReal = 0.5;
      }
   }
   private RetCode lrsiOpenImpl( LrsiStream sp, double inReal[], int startIdx, double optInGamma, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int i;
      int outIdx;
      int today;
      int lookbackTotal;
      double x0 = 0;
      double l0 = 0;
      double l1 = 0;
      double l2 = 0;
      double l3 = 0;
      double prevL0;
      double pole;
      double prevL1;
      double oneMinusPole;
      double prevL2;
      double prevL3;
      double d0 = 0;
      double d1 = 0;
      double d2 = 0;
      double net = 0;
      double total = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInGamma == REAL_DEFAULT ) {
         optInGamma = 5e-1;
      } else if( !(optInGamma >= 0e0 && optInGamma <= 9.9e-1) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* prevL0, prevL1 and prevL2 are declared between constants for the C stream
       * handle: side by side, gcc stores them as one vector, and the next bar's
       * loads wait for it.
       */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = lrsiLookback(optInGamma);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* A local, not optInGamma, in the loops: its products are what fuses. */
      pole = optInGamma;
      oneMinusPole = 1.0 - pole;
      /* Seed: the steady state of a constant input equal to the first bar. */
      today = startIdx - lookbackTotal;
      prevL0 = inReal[today];
      prevL1 = prevL0;
      prevL2 = prevL0;
      prevL3 = prevL0;
      today += 1;
      i = lookbackTotal - 1;
      while( i != 0 ) {
         x0 = inReal[today];
         l0 = Math.fma(pole, prevL0 - x0, x0);
         l1 = Math.fma(pole, prevL1 - l0, prevL0);
         l2 = Math.fma(pole, prevL2 - l1, prevL1);
         l3 = Math.fma(pole, prevL3 - l2, prevL2);
         prevL0 = l0;
         prevL1 = l1;
         prevL2 = l2;
         prevL3 = l3;
         today += 1;
         i -= 1;
      }
      outIdx = 0;
      while( today <= endIdx ) {
         /* Each tap in two operations: g*(own previous - l) + previous of the tap
          * before is the formula's three terms, and exact on a constant input.
          */
         x0 = inReal[today];
         l0 = Math.fma(pole, prevL0 - x0, x0);
         l1 = Math.fma(pole, prevL1 - l0, prevL0);
         l2 = Math.fma(pole, prevL2 - l1, prevL1);
         l3 = Math.fma(pole, prevL3 - l2, prevL2);
         prevL0 = l0;
         prevL1 = l1;
         prevL2 = l2;
         prevL3 = l3;
         /* CU/(CU + CD) without a branch: total = CU + CD and net = CU - CD.
          * Keep both sums in the same order: |net| <= total then holds after
          * rounding too, so the output stays in [0, 1] and is exactly 0 or 1 when
          * the three differences share a sign.
          */
         d0 = l0 - l1;
         d1 = l1 - l2;
         d2 = l2 - l3;
         net = d0 + d1 + d2;
         total = Math.abs(d0) + Math.abs(d1) + Math.abs(d2);
         /* On a flat input the taps come to rest up to about 1/(1 - gamma) rounding
          * errors apart, so the band has to widen by that factor.
          */
         if( !(Math.abs(total * oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3))) ) {
            outReal[outIdx * outStride] = 0.5 * (net / total + 1.0);
         } else {
            outReal[outIdx * outStride] = 0.5;
         }
         outIdx = outIdx + 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      sp.optInGamma = optInGamma;
      sp.prevL0 = prevL0;
      sp.pole = pole;
      sp.prevL1 = prevL1;
      sp.oneMinusPole = oneMinusPole;
      sp.prevL2 = prevL2;
      sp.prevL3 = prevL3;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* lrsiOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   LrsiStream lrsiOpenAndFillInternal( double inReal[], int startIdx, double optInGamma, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      LrsiStream sp = new LrsiStream(this);
      RetCode retCode = lrsiOpenImpl(sp, inReal, startIdx, optInGamma, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("LRSI openAndFill", inReal.length, startIdx, lrsiLookback(optInGamma));
      }
      throw streamFailure("LRSI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind lrsiOpen (composition seam). */
   LrsiStream lrsiOpenInternal( double inReal[], int startIdx, double optInGamma )
   {
      LrsiStream sp = new LrsiStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = lrsiOpenImpl(sp, inReal, startIdx, optInGamma, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("LRSI open", inReal.length, startIdx, lrsiLookback(optInGamma));
      }
      throw streamFailure("LRSI open", retCode);
   }
   /**
    * Open a live LRSI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#lrsi} at that bar.
    * <p>The history must hold at least {@code lrsiLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Core#REAL_DEFAULT} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public LrsiStream lrsiOpen( double inReal[], double optInGamma )
   {
      requireArgument("LRSI open", "inReal", inReal);
      requireHistory("LRSI open", inReal.length);
      return lrsiOpenInternal(inReal, 0, optInGamma);
   }
   /**
    * {@link Core#lrsiOpen} that also fills the output array(s) bit-identically
    * to {@link Core#lrsi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link LrsiStream#outRange()}.
    */
   public LrsiStream lrsiOpenAndFill( double inReal[], double optInGamma, double outReal[] )
   {
      requireArgument("LRSI openAndFill", "inReal", inReal);
      requireHistory("LRSI openAndFill", inReal.length);
      int guardOutLen = openFillCount("LRSI openAndFill", inReal.length, lrsiLookback(optInGamma));
      requireLength("LRSI openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("LRSI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return lrsiOpenAndFillInternal(inReal, 0, optInGamma, outBegIdx, outNBElement, outReal);
   }
