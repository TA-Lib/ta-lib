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
 *  112400 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070226 MF,CC  Allow period of 1: output is an exact copy of the
 *                input, consistent with TA_MA (issues #48, #59). The
 *                natural math (3*e1 - 3*e2 + e3 with e1=e2=e3=x) is
 *                exact on x86 but not under FMA contraction (ARM64
 *                clang leaves ~1e-14 residue), so the copy is explicit.
 *  070526 MF,CC  Speed optimization: compute the three EMA in a single
 *                lockstep pass (bit-exact, no temporary buffers).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC  Fix #690. Faster: the averages carried unscaled.
 */

   /**
    * Number of leading input bars {@link Core#tema} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod EMA period used for all three passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int temaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      int retValue;
      /* Get lookack for one EMA. */
      retValue = emaLookback(optInTimePeriod);
      return retValue * 3 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#tema}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod EMA period used for all three passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int temaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( temaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode temaImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double prevEMA1;
      double prevEMA2;
      double prevEMA3;
      double tempReal;
      double optInK_1;
      double emaBeta;
      double weight1;
      double weight2;
      double weight3;
      double scaled1;
      double scaled2;
      double scaled3;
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
      /* For an explanation of this function, please read:
       *
       * Stocks & Commodities V. 12:1 (11-19):
       *   Smoothing Data With Faster Moving Averages
       * Stocks & Commodities V. 12:2 (72-80):
       *   Smoothing Data With Less Lag
       *
       * Both magazine articles written by Patrick G. Mulloy
       *
       * Essentially, a TEMA of time serie 't' is:
       *   EMA1 = EMA(t,period)
       *   EMA2 = EMA(EMA(t,period),period)
       *   EMA3 = EMA(EMA(EMA(t,period),period))
       *   TEMA = 3*EMA1 - 3*EMA2 + EMA3
       *
       * TEMA offers a moving average with less lags then the
       * traditional EMA.
       *
       * Do not confuse a TEMA with EMA3. Both are called "Triple EMA"
       * in the litterature.
       *
       * DEMA is very similar (and from the same author).
       */
      /* Will change only on success. */
      outNBElement.value = 0;
      outBegIdx.value = 0;
      /* Adjust startIdx to account for the lookback period. */
      lookbackEMA = emaLookback(optInTimePeriod);
      lookbackTotal = lookbackEMA * 3;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      /* No smoothing at period of 1: the output is a copy of the input
       * (same convention as TA_MA for every MAType). Explicit because the
       * 3*e1 - 3*e2 + e3 composition cancels exactly only without FMA
       * contraction; ARM64 fused multiply-add leaves ~1e-14 residue.
       */
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         while( startIdx <= endIdx ) {
            outReal[outIdx++] = inReal[startIdx++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      /* The three EMA are computed in a single lockstep pass: each new
       * EMA1 value is immediately fed into EMA2, and each new EMA2 value
       * into EMA3. No temporary buffers are needed.
       *
       * The arithmetic order below is the bit-exactness contract
       * (do not reorder or fuse operations):
       *  - EMA recursion: beta*sum + x, a sum 1/k times the EMA: the k's sit in the
       *    combine's weights.
       *  - Each EMA's default seed is the sum of its first 'period'
       *    inputs, accumulated from 0.0 in input order (0.0+x is
       *    not x for x=-0.0), divided by the period.
       *  - The combine is the scaled EMA3, plus the scaled EMA1 less
       *    the scaled EMA2.
       *
       * In-place (inReal == outReal) is supported: outReal[outIdx]
       * is written only after inReal[startIdx+outIdx] was read.
       */
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      weight1 = 3.0 * optInK_1;
      weight2 = weight1 * optInK_1;
      weight3 = optInK_1 * optInK_1 * optInK_1;
      /* The first-bar seed does not move with startIdx: EMA1 starts on
       * inReal[0], each later EMA on the first value of the one feeding it.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA1 = inReal[0] / optInK_1;
         today = 1;
         while( today <= startIdx - lookbackEMA * 2 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         }
         prevEMA2 = prevEMA1 / optInK_1;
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
         prevEMA1 = tempReal / optInTimePeriod / optInK_1;
         /* Advance EMA1 alone through its unstable period, up to
          * the bar where EMA2 seeding begins.
          */
         while( today <= startIdx - lookbackEMA * 2 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         }
         /* Seed EMA2 with a simple average of the first 'period'
          * EMA1 values, accumulated as EMA1 produces them.
          */
         tempReal = 0.0;
         tempReal += prevEMA1;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
            tempReal += prevEMA1;
         }
         prevEMA2 = tempReal / optInTimePeriod / optInK_1;
      }
      /* Advance EMA1 and EMA2 in lockstep through the unstable
       * period of EMA2, up to the bar where EMA3 seeding begins.
       */
      while( today <= startIdx - lookbackEMA ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA3 = prevEMA2 / optInK_1;
      } else {
         /* Seed EMA3 with a simple average of the first 'period'
          * EMA2 values, accumulated as EMA2 produces them.
          */
         tempReal = 0.0;
         tempReal += prevEMA2;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
            prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
            tempReal += prevEMA2;
         }
         prevEMA3 = tempReal / optInTimePeriod / optInK_1;
      }
      /* Advance all three EMA in lockstep through the unstable
       * period of EMA3, up to the first output bar.
       */
      while( today <= startIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(emaBeta, prevEMA3, prevEMA2);
      }
      /* Stable zone: keep advancing the three EMA in lockstep and
       * write the TEMA into the output.
       */
      scaled1 = weight1 * prevEMA1;
      scaled2 = weight2 * prevEMA2;
      scaled3 = weight3 * prevEMA3;
      outReal[0] = scaled3 + (scaled1 - scaled2);
      outIdx = 1;
      while( today <= endIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(emaBeta, prevEMA3, prevEMA2);
         scaled1 = weight1 * prevEMA1;
         scaled2 = weight2 * prevEMA2;
         scaled3 = weight3 * prevEMA3;
         outReal[outIdx++] = scaled3 + (scaled1 - scaled2);
      }
      /* Succeed. Indicate where the output starts relative to
       * the caller input.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode temaImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     int optInTimePeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double prevEMA1;
      double prevEMA2;
      double prevEMA3;
      double tempReal;
      double optInK_1;
      double emaBeta;
      double weight1;
      double weight2;
      double weight3;
      double scaled1;
      double scaled2;
      double scaled3;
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
      lookbackTotal = lookbackEMA * 3;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         while( startIdx <= endIdx ) {
            outReal[outIdx++] = (double)inReal[startIdx++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      weight1 = 3.0 * optInK_1;
      weight2 = weight1 * optInK_1;
      weight3 = optInK_1 * optInK_1 * optInK_1;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA1 = (double)inReal[0] / optInK_1;
         today = 1;
         while( today <= startIdx - lookbackEMA * 2 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
         }
         prevEMA2 = prevEMA1 / optInK_1;
      } else {
         today = startIdx - lookbackTotal;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += (double)inReal[today++];
         }
         prevEMA1 = tempReal / optInTimePeriod / optInK_1;
         while( today <= startIdx - lookbackEMA * 2 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
         }
         tempReal = 0.0;
         tempReal += prevEMA1;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
            tempReal += prevEMA1;
         }
         prevEMA2 = tempReal / optInTimePeriod / optInK_1;
      }
      while( today <= startIdx - lookbackEMA ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA3 = prevEMA2 / optInK_1;
      } else {
         tempReal = 0.0;
         tempReal += prevEMA2;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
            prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
            tempReal += prevEMA2;
         }
         prevEMA3 = tempReal / optInTimePeriod / optInK_1;
      }
      while( today <= startIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(emaBeta, prevEMA3, prevEMA2);
      }
      scaled1 = weight1 * prevEMA1;
      scaled2 = weight2 * prevEMA2;
      scaled3 = weight3 * prevEMA3;
      outReal[0] = scaled3 + (scaled1 - scaled2);
      outIdx = 1;
      while( today <= endIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, (double)inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(emaBeta, prevEMA3, prevEMA2);
         scaled1 = weight1 * prevEMA1;
         scaled2 = weight2 * prevEMA2;
         scaled3 = weight3 * prevEMA3;
         outReal[outIdx++] = scaled3 + (scaled1 - scaled2);
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Triple Exponential Moving Average: a smoothed price overlay built from
    * three successively-applied EMAs to reduce lag versus a plain EMA. Distinct
    * from EMA3, also called "triple EMA" in the literature.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/tema">ta-lib.org/functions/tema</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input. Allowed since 0.6.5 (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#temaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/data series.
    * @param optInTimePeriod EMA period used for all three passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal The TEMA line. Must hold at least
    *        {@code endIdx - max(startIdx, temaLookback(...)) + 1} values, and never be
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
    * @see Core#dema
    * @see Core#t3
    */
   public OutRange tema( int startIdx,
                         int endIdx,
                         double inReal[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("TEMA", startIdx, endIdx);
      int guardStart = clampedStart("TEMA", startIdx, temaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("TEMA", "inReal", inReal, guardInLen);
      requireLength("TEMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = temaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("TEMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Triple Exponential Moving Average: a smoothed price overlay built from
    * three successively-applied EMAs to reduce lag versus a plain EMA. Distinct
    * from EMA3, also called "triple EMA" in the literature.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/tema">ta-lib.org/functions/tema</a>.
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
    * {@link Core#temaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/data series.
    * @param optInTimePeriod EMA period used for all three passes (default 30;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal The TEMA line. Must hold at least
    *        {@code endIdx - max(startIdx, temaLookback(...)) + 1} values, and never be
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
    * @see Core#dema
    * @see Core#t3
    */
   public OutRange tema( int startIdx,
                         int endIdx,
                         float inReal[],
                         int optInTimePeriod,
                         double outReal[] )
   {
      requireIndexRange("TEMA", startIdx, endIdx);
      int guardStart = clampedStart("TEMA", startIdx, temaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("TEMA", "inReal", inReal, guardInLen);
      requireLength("TEMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = temaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("TEMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live TEMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#tema} over the same series.
    * Open with {@link Core#temaOpen}; there is no close — the handle is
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
   public static final class TemaStream {
      private double prevEMA2;
      private double cur_outReal;
      private double prevEMA1;
      private double weight3;
      private double emaBeta;
      private double weight2;
      private double prevEMA3;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private int outRangeBegIdx;

      private TemaStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#tema} reports over the same bars: the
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
            throw failure("TEMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private TemaStream( TemaStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.prevEMA1 = other.prevEMA1;
         this.prevEMA2 = other.prevEMA2;
         this.prevEMA3 = other.prevEMA3;
         this.emaBeta = other.emaBeta;
         this.weight2 = other.weight2;
         this.weight3 = other.weight3;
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
               throw failure("TEMA update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("TEMA update", "inReal");
            Core.temaRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("TEMA update", "inReal");
         Core.temaStepImpl(this, inReal);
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
            throw nonFiniteBar("TEMA peek", "inReal");
         TemaStream sp = this;
         double scaled1;
         double scaled2;
         double scaled3;
         double cur_outReal;
         double prevEMA1 = sp.prevEMA1;
         double prevEMA2 = sp.prevEMA2;
         double prevEMA3 = sp.prevEMA3;
         if( sp.left < 0 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         prevEMA1 = Math.fma(sp.emaBeta, prevEMA1, inReal);
         prevEMA2 = Math.fma(sp.emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(sp.emaBeta, prevEMA3, prevEMA2);
         scaled1 = (3.0 * (1.0 - sp.emaBeta)) * prevEMA1;
         scaled2 = sp.weight2 * prevEMA2;
         scaled3 = sp.weight3 * prevEMA3;
         cur_outReal = scaled3 + (scaled1 - scaled2);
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
      public TemaStream clone() {
         return new TemaStream(this);
      }
   }
   private static void temaStepImpl( TemaStream sp, double inReal )
   {
      double scaled1;
      double scaled2;
      double scaled3;
      sp.prevEMA1 = Math.fma(sp.emaBeta, sp.prevEMA1, inReal);
      sp.prevEMA2 = Math.fma(sp.emaBeta, sp.prevEMA2, sp.prevEMA1);
      sp.prevEMA3 = Math.fma(sp.emaBeta, sp.prevEMA3, sp.prevEMA2);
      scaled1 = (3.0 * (1.0 - sp.emaBeta)) * sp.prevEMA1;
      scaled2 = sp.weight2 * sp.prevEMA2;
      scaled3 = sp.weight3 * sp.prevEMA3;
      sp.cur_outReal = scaled3 + (scaled1 - scaled2);
   }
   private static void temaRareStepImpl( TemaStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode temaOpenImpl( TemaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double prevEMA1;
      double prevEMA2;
      double prevEMA3;
      double tempReal = 0;
      double optInK_1;
      double emaBeta;
      double weight1;
      double weight2;
      double weight3;
      double scaled1;
      double scaled2;
      double scaled3;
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
         int fillLb = temaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.prevEMA1 = 0.0;
         sp.prevEMA2 = 0.0;
         sp.prevEMA3 = 0.0;
         sp.emaBeta = 0.0;
         sp.weight2 = 0.0;
         sp.weight3 = 0.0;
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
      /* For an explanation of this function, please read:
       *
       * Stocks & Commodities V. 12:1 (11-19):
       *   Smoothing Data With Faster Moving Averages
       * Stocks & Commodities V. 12:2 (72-80):
       *   Smoothing Data With Less Lag
       *
       * Both magazine articles written by Patrick G. Mulloy
       *
       * Essentially, a TEMA of time serie 't' is:
       *   EMA1 = EMA(t,period)
       *   EMA2 = EMA(EMA(t,period),period)
       *   EMA3 = EMA(EMA(EMA(t,period),period))
       *   TEMA = 3*EMA1 - 3*EMA2 + EMA3
       *
       * TEMA offers a moving average with less lags then the
       * traditional EMA.
       *
       * Do not confuse a TEMA with EMA3. Both are called "Triple EMA"
       * in the litterature.
       *
       * DEMA is very similar (and from the same author).
       */
      /* Will change only on success. */
      outNBElement.value = 0;
      outBegIdx.value = 0;
      /* Adjust startIdx to account for the lookback period. */
      lookbackEMA = emaLookback(optInTimePeriod);
      lookbackTotal = lookbackEMA * 3;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* The three EMA are computed in a single lockstep pass: each new
       * EMA1 value is immediately fed into EMA2, and each new EMA2 value
       * into EMA3. No temporary buffers are needed.
       *
       * The arithmetic order below is the bit-exactness contract
       * (do not reorder or fuse operations):
       *  - EMA recursion: beta*sum + x, a sum 1/k times the EMA: the k's sit in the
       *    combine's weights.
       *  - Each EMA's default seed is the sum of its first 'period'
       *    inputs, accumulated from 0.0 in input order (0.0+x is
       *    not x for x=-0.0), divided by the period.
       *  - The combine is the scaled EMA3, plus the scaled EMA1 less
       *    the scaled EMA2.
       *
       * In-place (inReal == outReal) is supported: outReal[outIdx]
       * is written only after inReal[startIdx+outIdx] was read.
       */
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      weight1 = 3.0 * optInK_1;
      weight2 = weight1 * optInK_1;
      weight3 = optInK_1 * optInK_1 * optInK_1;
      /* The first-bar seed does not move with startIdx: EMA1 starts on
       * inReal[0], each later EMA on the first value of the one feeding it.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA1 = inReal[0] / optInK_1;
         today = 1;
         while( today <= startIdx - lookbackEMA * 2 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         }
         prevEMA2 = prevEMA1 / optInK_1;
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
         prevEMA1 = tempReal / optInTimePeriod / optInK_1;
         /* Advance EMA1 alone through its unstable period, up to
          * the bar where EMA2 seeding begins.
          */
         while( today <= startIdx - lookbackEMA * 2 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         }
         /* Seed EMA2 with a simple average of the first 'period'
          * EMA1 values, accumulated as EMA1 produces them.
          */
         tempReal = 0.0;
         tempReal += prevEMA1;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
            tempReal += prevEMA1;
         }
         prevEMA2 = tempReal / optInTimePeriod / optInK_1;
      }
      /* Advance EMA1 and EMA2 in lockstep through the unstable
       * period of EMA2, up to the bar where EMA3 seeding begins.
       */
      while( today <= startIdx - lookbackEMA ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevEMA3 = prevEMA2 / optInK_1;
      } else {
         /* Seed EMA3 with a simple average of the first 'period'
          * EMA2 values, accumulated as EMA2 produces them.
          */
         tempReal = 0.0;
         tempReal += prevEMA2;
         i = optInTimePeriod - 1;
         while( i-- > 0 ) {
            prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
            prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
            tempReal += prevEMA2;
         }
         prevEMA3 = tempReal / optInTimePeriod / optInK_1;
      }
      /* Advance all three EMA in lockstep through the unstable
       * period of EMA3, up to the first output bar.
       */
      while( today <= startIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(emaBeta, prevEMA3, prevEMA2);
      }
      /* Stable zone: keep advancing the three EMA in lockstep and
       * write the TEMA into the output.
       */
      scaled1 = weight1 * prevEMA1;
      scaled2 = weight2 * prevEMA2;
      scaled3 = weight3 * prevEMA3;
      outReal[0 * outStride] = scaled3 + (scaled1 - scaled2);
      outIdx = 1;
      while( today <= endIdx ) {
         prevEMA1 = Math.fma(emaBeta, prevEMA1, inReal[today++]);
         prevEMA2 = Math.fma(emaBeta, prevEMA2, prevEMA1);
         prevEMA3 = Math.fma(emaBeta, prevEMA3, prevEMA2);
         scaled1 = weight1 * prevEMA1;
         scaled2 = weight2 * prevEMA2;
         scaled3 = weight3 * prevEMA3;
         outReal[outIdx++ * outStride] = scaled3 + (scaled1 - scaled2);
      }
      /* Succeed. Indicate where the output starts relative to
       * the caller input.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      sp.prevEMA1 = prevEMA1;
      sp.prevEMA2 = prevEMA2;
      sp.prevEMA3 = prevEMA3;
      sp.emaBeta = emaBeta;
      sp.weight2 = weight2;
      sp.weight3 = weight3;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* temaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   TemaStream temaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      TemaStream sp = new TemaStream();
      RetCode retCode = temaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("TEMA openAndFill", inReal.length, startIdx, temaLookback(optInTimePeriod));
      }
      throw streamFailure("TEMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind temaOpen (composition seam). */
   TemaStream temaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      TemaStream sp = new TemaStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = temaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("TEMA open", inReal.length, startIdx, temaLookback(optInTimePeriod));
      }
      throw streamFailure("TEMA open", retCode);
   }
   /**
    * Open a live TEMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#tema} at that bar.
    * <p>The history must hold at least {@code temaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public TemaStream temaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("TEMA open", "inReal", inReal);
      requireHistory("TEMA open", inReal.length);
      return temaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#temaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#tema} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link TemaStream#outRange()}.
    */
   public TemaStream temaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("TEMA openAndFill", "inReal", inReal);
      requireHistory("TEMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("TEMA openAndFill", inReal.length, temaLookback(optInTimePeriod));
      requireLength("TEMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("TEMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return temaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double temaStepTape( TemaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      if( sp.left < 0 )
         temaRareStepImpl(sp, inReal);
      else
         temaStepImpl(sp, inReal);
      sp.left--;
      return sp.cur_outReal;
   }
   private double temaPeekTape( TemaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      return sp.peek(inReal);
   }
   private int temaTapeDetach( TemaStream sp )
   {
      return 0;
   }
