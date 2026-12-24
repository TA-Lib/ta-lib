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
 *  071126 MF,CC  Inline the fixed-26/12 MACD lockstep pass (was a
 *                delegation to macd(...,0,0,...)); bit-exact, streamable.
 *  080926 MF,CC  Explicit no-smoothing signal at a signal period of 1.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

   /**
    * Number of leading input bars {@link Core#macdfix} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInSignalPeriod Smoothing period for the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int macdfixLookback( int optInSignalPeriod )
   {
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return -1;
      }
      /* The lookback is driven by the signal line output.
       *
       * (must also account for the initial data consume
       *  by the fix 26 period EMA).
       */
      return emaLookback(26) + emaLookback(optInSignalPeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#macdfix}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInSignalPeriod Smoothing period for the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int macdfixDisplayShift( int optInSignalPeriod, int outputIdx )
   {
      if( macdfixLookback( optInSignalPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode macdfixImpl( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInSignalPeriod,
                        MInteger outBegIdx,
                        MInteger outNBElement,
                        double outMACD[],
                        double outMACDSignal[],
                        double outMACDHist[] )
   {
      double prevFast;
      double prevSlow;
      double prevSignal;
      double signalValue;
      double macdValue;
      double tempReal;
      double slowK;
      double fastK;
      double signalK;
      double slowBeta;
      double fastBeta;
      double signalBeta;
      int i;
      int today;
      int outIdx;
      int lookbackTotal;
      int lookbackSignal;
      int optInFastPeriod;
      int optInSlowPeriod;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == outMACDHist ) {
         return RetCode.BAD_PARAM ;
      }
      optInFastPeriod = 12;
      optInSlowPeriod = 26;
      /* MACDFIX is the fixed 26/12 MACD: the fast/slow periods and their
       * smoothing factors are hardcoded (the general MACD selects these
       * exact values when its fast/slow period arguments are 0). Only the
       * signal period is caller-provided.
       *    Fix 12 -> fastK = 0.15
       *    Fix 26 -> slowK = 0.075
       */
      fastK = 0.15;
      fastBeta = 1.0 - fastK;
      fastK = 1.0 - fastBeta;
      slowK = 0.075;
      slowBeta = 1.0 - slowK;
      slowK = 1.0 - slowBeta;
      /* A signal period of 1 disables signal-line smoothing: the signal IS the
       * MACD line and the histogram is exactly zero. The recursion, at a beta
       * of 0.0 and a k of 1.0, loses the sign of a -0.0 line value; the arm sits
       * on what is written, not on prevSignal, whose next step waits on it.
       */
      signalBeta = (double)(optInSignalPeriod - 1) / (double)(optInSignalPeriod + 1);
      signalK = 1.0 - signalBeta;
      if( signalBeta < 0.5 ) {
         signalBeta = 1.0 - signalK;
      }
      lookbackSignal = emaLookback(optInSignalPeriod);
      /* Move up the start index if there is not
       * enough initial data.
       */
      lookbackTotal = lookbackSignal;
      lookbackTotal += emaLookback(26);
      /* fixed slow period */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Everything is computed in a single lockstep pass: each bar
       * advances the fast and slow EMA (two independent recursions),
       * their difference is the MACD line, and each MACD-line value
       * is immediately fed into the signal EMA. No temporary buffers.
       *
       * The arithmetic order below is the bit-exactness contract
       * (do not reorder or fuse operations):
       *  - EMA recursion: k*x + beta*prev. Each pair must sum to
       *    exactly 1.0, or a flat input drifts off its level.
       *  - Each EMA's default seed is the sum of its first 'period'
       *    inputs, accumulated from 0.0 in input order, divided by
       *    the period. The fast and slow seed windows end on the
       *    same bar. The signal EMA's is formed the same way from the
       *    first 'signal period' MACD-line values.
       *
       * In-place (an output == inReal) is supported: outputs at
       * [outIdx] are written only after inReal[startIdx+outIdx] was
       * read.
       */
      /* The first-bar seed does not move with startIdx: both price EMA
       * start on inReal[0], the signal EMA on the first MACD-line value of
       * the call.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevFast = inReal[0];
         prevSlow = inReal[0];
         today = 1;
         while( today <= startIdx - lookbackSignal ) {
            tempReal = inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
         macdValue = prevFast - prevSlow;
         prevSignal = macdValue;
      } else {
         /* Seed each price EMA with a simple average of its first
          * 'period' price bars. The fast window is the tail of the
          * slow window: consume the leading slow-only bars first,
          * then accumulate both over the shared bars.
          */
         today = startIdx - lookbackTotal;
         tempReal = 0.0;
         i = optInSlowPeriod - optInFastPeriod;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevFast = 0.0;
         i = optInFastPeriod;
         while( i-- > 0 ) {
            prevFast += inReal[today];
            tempReal += inReal[today++];
         }
         prevSlow = tempReal / optInSlowPeriod;
         prevFast = prevFast / optInFastPeriod;
         /* Advance both EMA through their unstable period, up to the
          * first MACD-line bar.
          */
         while( today <= startIdx - lookbackSignal ) {
            tempReal = inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
         macdValue = prevFast - prevSlow;
         /* Seed the signal EMA with a simple average of the first
          * 'signal period' MACD-line values, accumulated as they are
          * produced.
          */
         prevSignal = 0.0;
         prevSignal += macdValue;
         i = optInSignalPeriod - 1;
         while( i-- > 0 ) {
            tempReal = inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
            macdValue = prevFast - prevSlow;
            prevSignal += macdValue;
         }
         prevSignal = prevSignal / optInSignalPeriod;
      }
      /* Advance everything in lockstep through the unstable period
       * of the signal EMA, up to the first output bar.
       */
      while( today <= startIdx ) {
         tempReal = inReal[today++];
         prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
         prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(signalBeta, prevSignal, signalK * macdValue);
      }
      /* Stable zone: keep advancing in lockstep and write the three
       * outputs.
       */
      signalValue = prevSignal;
      if( optInSignalPeriod == 1 ) {
         signalValue = macdValue;
      }
      outMACD[0] = macdValue;
      outMACDSignal[0] = signalValue;
      outMACDHist[0] = macdValue - signalValue;
      outIdx = 1;
      while( today <= endIdx ) {
         tempReal = inReal[today++];
         prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
         prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(signalBeta, prevSignal, signalK * macdValue);
         signalValue = prevSignal;
         if( optInSignalPeriod == 1 ) {
            signalValue = macdValue;
         }
         outMACD[outIdx] = macdValue;
         outMACDSignal[outIdx] = signalValue;
         outMACDHist[outIdx] = macdValue - signalValue;
         outIdx += 1;
      }
      /* All done! Indicate the output limits and return success. */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode macdfixImpl( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInSignalPeriod,
                        MInteger outBegIdx,
                        MInteger outNBElement,
                        double outMACD[],
                        double outMACDSignal[],
                        double outMACDHist[] )
   {
      double prevFast;
      double prevSlow;
      double prevSignal;
      double signalValue;
      double macdValue;
      double tempReal;
      double slowK;
      double fastK;
      double signalK;
      double slowBeta;
      double fastBeta;
      double signalBeta;
      int i;
      int today;
      int outIdx;
      int lookbackTotal;
      int lookbackSignal;
      int optInFastPeriod;
      int optInSlowPeriod;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == outMACDHist ) {
         return RetCode.BAD_PARAM ;
      }
      optInFastPeriod = 12;
      optInSlowPeriod = 26;
      fastK = 0.15;
      fastBeta = 1.0 - fastK;
      fastK = 1.0 - fastBeta;
      slowK = 0.075;
      slowBeta = 1.0 - slowK;
      slowK = 1.0 - slowBeta;
      signalBeta = (double)(optInSignalPeriod - 1) / (double)(optInSignalPeriod + 1);
      signalK = 1.0 - signalBeta;
      if( signalBeta < 0.5 ) {
         signalBeta = 1.0 - signalK;
      }
      lookbackSignal = emaLookback(optInSignalPeriod);
      lookbackTotal = lookbackSignal;
      lookbackTotal += emaLookback(26);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevFast = (double)inReal[0];
         prevSlow = (double)inReal[0];
         today = 1;
         while( today <= startIdx - lookbackSignal ) {
            tempReal = (double)inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
         macdValue = prevFast - prevSlow;
         prevSignal = macdValue;
      } else {
         today = startIdx - lookbackTotal;
         tempReal = 0.0;
         i = optInSlowPeriod - optInFastPeriod;
         while( i-- > 0 ) {
            tempReal += (double)inReal[today++];
         }
         prevFast = 0.0;
         i = optInFastPeriod;
         while( i-- > 0 ) {
            prevFast += (double)inReal[today];
            tempReal += (double)inReal[today++];
         }
         prevSlow = tempReal / optInSlowPeriod;
         prevFast = prevFast / optInFastPeriod;
         while( today <= startIdx - lookbackSignal ) {
            tempReal = (double)inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
         macdValue = prevFast - prevSlow;
         prevSignal = 0.0;
         prevSignal += macdValue;
         i = optInSignalPeriod - 1;
         while( i-- > 0 ) {
            tempReal = (double)inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
            macdValue = prevFast - prevSlow;
            prevSignal += macdValue;
         }
         prevSignal = prevSignal / optInSignalPeriod;
      }
      while( today <= startIdx ) {
         tempReal = (double)inReal[today++];
         prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
         prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(signalBeta, prevSignal, signalK * macdValue);
      }
      signalValue = prevSignal;
      if( optInSignalPeriod == 1 ) {
         signalValue = macdValue;
      }
      outMACD[0] = macdValue;
      outMACDSignal[0] = signalValue;
      outMACDHist[0] = macdValue - signalValue;
      outIdx = 1;
      while( today <= endIdx ) {
         tempReal = (double)inReal[today++];
         prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
         prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(signalBeta, prevSignal, signalK * macdValue);
         signalValue = prevSignal;
         if( optInSignalPeriod == 1 ) {
            signalValue = macdValue;
         }
         outMACD[outIdx] = macdValue;
         outMACDSignal[outIdx] = signalValue;
         outMACDHist[outIdx] = macdValue - signalValue;
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * MACD with the fast/slow EMAs fixed to the classic 12/26 periods (with the
    * classic fixed smoothing factors 0.15 and 0.075), exposing only the signal
    * period. Signal-line crossovers and histogram sign flag momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/macdfix">ta-lib.org/functions/macdfix</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A signal period of 1 disables signal-line smoothing: the signal equals the MACD line and the histogram is zero. Before 0.6.5 this parameter value produced misaligned output (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#macdfixLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series (typically close)
    * @param optInSignalPeriod Smoothing period for the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outMACD Fixed EMA12 minus EMA26. Must hold at least
    *        {@code endIdx - max(startIdx, macdfixLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDSignal EMA of the MACD line. Must hold at least
    *        {@code endIdx - max(startIdx, macdfixLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDHist MACD minus signal. Must hold at least
    *        {@code endIdx - max(startIdx, macdfixLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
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
    * @see Core#macd
    * @see Core#macdext
    * @see Core#ema
    * @see Core#apo
    */
   public OutRange macdfix( int startIdx,
                            int endIdx,
                            double inReal[],
                            int optInSignalPeriod,
                            double outMACD[],
                            double outMACDSignal[],
                            double outMACDHist[] )
   {
      requireIndexRange("MACDFIX", startIdx, endIdx);
      int guardStart = clampedStart("MACDFIX", startIdx, macdfixLookback(optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MACDFIX", "inReal", inReal, guardInLen);
      requireLength("MACDFIX", "outMACD", outMACD, guardOutLen);
      requireLength("MACDFIX", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACDFIX", "outMACDHist", outMACDHist, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = macdfixImpl(startIdx, endIdx, inReal, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MACDFIX", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * MACD with the fast/slow EMAs fixed to the classic 12/26 periods (with the
    * classic fixed smoothing factors 0.15 and 0.075), exposing only the signal
    * period. Signal-line crossovers and histogram sign flag momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/macdfix">ta-lib.org/functions/macdfix</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A signal period of 1 disables signal-line smoothing: the signal equals the MACD line and the histogram is zero. Before 0.6.5 this parameter value produced misaligned output (issues #48/#59).</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#macdfixLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series (typically close)
    * @param optInSignalPeriod Smoothing period for the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outMACD Fixed EMA12 minus EMA26. Must hold at least
    *        {@code endIdx - max(startIdx, macdfixLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDSignal EMA of the MACD line. Must hold at least
    *        {@code endIdx - max(startIdx, macdfixLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMACDHist MACD minus signal. Must hold at least
    *        {@code endIdx - max(startIdx, macdfixLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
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
    * @see Core#macd
    * @see Core#macdext
    * @see Core#ema
    * @see Core#apo
    */
   public OutRange macdfix( int startIdx,
                            int endIdx,
                            float inReal[],
                            int optInSignalPeriod,
                            double outMACD[],
                            double outMACDSignal[],
                            double outMACDHist[] )
   {
      requireIndexRange("MACDFIX", startIdx, endIdx);
      int guardStart = clampedStart("MACDFIX", startIdx, macdfixLookback(optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MACDFIX", "inReal", inReal, guardInLen);
      requireLength("MACDFIX", "outMACD", outMACD, guardOutLen);
      requireLength("MACDFIX", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACDFIX", "outMACDHist", outMACDHist, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = macdfixImpl(startIdx, endIdx, inReal, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MACDFIX", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MACDFIX stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#macdfix} over the same series.
    * Open with {@link Core#macdfixOpen}; there is no close — the handle is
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
   public static final class MacdfixStream {
      private double prevSignal;
      private double slowK;
      private double fastK;
      private double signalK;
      private double slowBeta;
      private double fastBeta;
      private double signalBeta;
      private double cur_outMACD;
      private double cur_outMACDSignal;
      private double prevFast;
      private double cur_outMACDHist;
      private double prevSlow;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private int outRangeBegIdx;

      private MacdfixStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#macdfix} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(MacdfixOut)} keeps answering the previous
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
            throw failure("MACDFIX advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private MacdfixStream( MacdfixStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.prevFast = other.prevFast;
         this.prevSlow = other.prevSlow;
         this.prevSignal = other.prevSignal;
         this.slowK = other.slowK;
         this.fastK = other.fastK;
         this.signalK = other.signalK;
         this.slowBeta = other.slowBeta;
         this.fastBeta = other.fastBeta;
         this.signalBeta = other.signalBeta;
         this.cur_outMACD = other.cur_outMACD;
         this.cur_outMACDSignal = other.cur_outMACDSignal;
         this.cur_outMACDHist = other.cur_outMACDHist;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(MacdfixOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, MacdfixOut out ) {
         int left = this.left;
         if( left <= 0 ) {
            if( (left & 0x7FFFFFFF) == 0 )
               throw failure("MACDFIX update", RetCode.OUT_OF_RANGE_END_INDEX);
            requireArgument("MACDFIX update", "out", out);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("MACDFIX update", "inReal");
            Core.macdfixRareStepImpl(this, inReal);
            this.left = left - 1;
            out.macd = this.cur_outMACD;
            out.macdSignal = this.cur_outMACDSignal;
            out.macdHist = this.cur_outMACDHist;
            return;
         }
         requireArgument("MACDFIX update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MACDFIX update", "inReal");
         Core.macdfixStepImpl(this, inReal);
         this.left = left - 1;
         out.macd = this.cur_outMACD;
         out.macdSignal = this.cur_outMACDSignal;
         out.macdHist = this.cur_outMACDHist;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inReal, MacdfixOut out ) {
         requireArgument("MACDFIX peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MACDFIX peek", "inReal");
         MacdfixStream sp = this;
         double signalValue;
         double macdValue;
         double tempReal;
         double cur_outMACD;
         double cur_outMACDHist;
         double cur_outMACDSignal;
         double prevFast = sp.prevFast;
         double prevSignal = sp.prevSignal;
         double prevSlow = sp.prevSlow;
         tempReal = inReal;
         prevFast = Math.fma(sp.fastBeta, prevFast, sp.fastK * tempReal);
         prevSlow = Math.fma(sp.slowBeta, prevSlow, sp.slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(sp.signalBeta, prevSignal, sp.signalK * macdValue);
         signalValue = prevSignal;
         if( sp.left < 0 ) {
            signalValue = macdValue;
         }
         cur_outMACD = macdValue;
         cur_outMACDSignal = signalValue;
         cur_outMACDHist = macdValue - signalValue;
         out.macd = cur_outMACD;
         out.macdSignal = cur_outMACDSignal;
         out.macdHist = cur_outMACDHist;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( MacdfixOut out ) {
         requireArgument("MACDFIX value", "out", out);
         out.macd = this.cur_outMACD;
         out.macdSignal = this.cur_outMACDSignal;
         out.macdHist = this.cur_outMACDHist;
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
      public MacdfixStream clone() {
         return new MacdfixStream(this);
      }
   }

   /**
    * The outputs of one MACDFIX bar, written by the stream into an object the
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
   public static final class MacdfixOut {
      /** Fixed EMA12 minus EMA26. */
      public double macd;
      /** EMA of the MACD line. */
      public double macdSignal;
      /** MACD minus signal. */
      public double macdHist;
   }
   private static void macdfixStepImpl( MacdfixStream sp, double inReal )
   {
      double signalValue;
      double macdValue;
      double tempReal;
      tempReal = inReal;
      sp.prevFast = Math.fma(sp.fastBeta, sp.prevFast, sp.fastK * tempReal);
      sp.prevSlow = Math.fma(sp.slowBeta, sp.prevSlow, sp.slowK * tempReal);
      macdValue = sp.prevFast - sp.prevSlow;
      sp.prevSignal = Math.fma(sp.signalBeta, sp.prevSignal, sp.signalK * macdValue);
      signalValue = sp.prevSignal;
      sp.cur_outMACD = macdValue;
      sp.cur_outMACDSignal = signalValue;
      sp.cur_outMACDHist = macdValue - signalValue;
   }
   private static void macdfixRareStepImpl( MacdfixStream sp, double inReal )
   {
      double signalValue;
      double macdValue;
      double tempReal;
      tempReal = inReal;
      sp.prevFast = Math.fma(sp.fastBeta, sp.prevFast, sp.fastK * tempReal);
      sp.prevSlow = Math.fma(sp.slowBeta, sp.prevSlow, sp.slowK * tempReal);
      macdValue = sp.prevFast - sp.prevSlow;
      sp.prevSignal = Math.fma(sp.signalBeta, sp.prevSignal, sp.signalK * macdValue);
      signalValue = sp.prevSignal;
      if( sp.left < 0 ) {
         signalValue = macdValue;
      }
      sp.cur_outMACD = macdValue;
      sp.cur_outMACDSignal = signalValue;
      sp.cur_outMACDHist = macdValue - signalValue;
   }
   private RetCode macdfixOpenImpl( MacdfixStream sp, double inReal[], int startIdx, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[], int outStride )
   {
      double prevFast;
      double prevSlow;
      double prevSignal;
      double signalValue;
      double macdValue;
      double tempReal = 0;
      double slowK;
      double fastK;
      double signalK;
      double slowBeta;
      double fastBeta;
      double signalBeta;
      int i = 0;
      int today;
      int outIdx;
      int lookbackTotal;
      int lookbackSignal;
      int optInFastPeriod;
      int optInSlowPeriod;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      optInFastPeriod = 12;
      optInSlowPeriod = 26;
      /* MACDFIX is the fixed 26/12 MACD: the fast/slow periods and their
       * smoothing factors are hardcoded (the general MACD selects these
       * exact values when its fast/slow period arguments are 0). Only the
       * signal period is caller-provided.
       *    Fix 12 -> fastK = 0.15
       *    Fix 26 -> slowK = 0.075
       */
      fastK = 0.15;
      fastBeta = 1.0 - fastK;
      fastK = 1.0 - fastBeta;
      slowK = 0.075;
      slowBeta = 1.0 - slowK;
      slowK = 1.0 - slowBeta;
      /* A signal period of 1 disables signal-line smoothing: the signal IS the
       * MACD line and the histogram is exactly zero. The recursion, at a beta
       * of 0.0 and a k of 1.0, loses the sign of a -0.0 line value; the arm sits
       * on what is written, not on prevSignal, whose next step waits on it.
       */
      signalBeta = (double)(optInSignalPeriod - 1) / (double)(optInSignalPeriod + 1);
      signalK = 1.0 - signalBeta;
      if( signalBeta < 0.5 ) {
         signalBeta = 1.0 - signalK;
      }
      lookbackSignal = emaLookback(optInSignalPeriod);
      /* Move up the start index if there is not
       * enough initial data.
       */
      lookbackTotal = lookbackSignal;
      lookbackTotal += emaLookback(26);
      /* fixed slow period */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Everything is computed in a single lockstep pass: each bar
       * advances the fast and slow EMA (two independent recursions),
       * their difference is the MACD line, and each MACD-line value
       * is immediately fed into the signal EMA. No temporary buffers.
       *
       * The arithmetic order below is the bit-exactness contract
       * (do not reorder or fuse operations):
       *  - EMA recursion: k*x + beta*prev. Each pair must sum to
       *    exactly 1.0, or a flat input drifts off its level.
       *  - Each EMA's default seed is the sum of its first 'period'
       *    inputs, accumulated from 0.0 in input order, divided by
       *    the period. The fast and slow seed windows end on the
       *    same bar. The signal EMA's is formed the same way from the
       *    first 'signal period' MACD-line values.
       *
       * In-place (an output == inReal) is supported: outputs at
       * [outIdx] are written only after inReal[startIdx+outIdx] was
       * read.
       */
      /* The first-bar seed does not move with startIdx: both price EMA
       * start on inReal[0], the signal EMA on the first MACD-line value of
       * the call.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         prevFast = inReal[0];
         prevSlow = inReal[0];
         today = 1;
         while( today <= startIdx - lookbackSignal ) {
            tempReal = inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
         macdValue = prevFast - prevSlow;
         prevSignal = macdValue;
      } else {
         /* Seed each price EMA with a simple average of its first
          * 'period' price bars. The fast window is the tail of the
          * slow window: consume the leading slow-only bars first,
          * then accumulate both over the shared bars.
          */
         today = startIdx - lookbackTotal;
         tempReal = 0.0;
         i = optInSlowPeriod - optInFastPeriod;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevFast = 0.0;
         i = optInFastPeriod;
         while( i-- > 0 ) {
            prevFast += inReal[today];
            tempReal += inReal[today++];
         }
         prevSlow = tempReal / optInSlowPeriod;
         prevFast = prevFast / optInFastPeriod;
         /* Advance both EMA through their unstable period, up to the
          * first MACD-line bar.
          */
         while( today <= startIdx - lookbackSignal ) {
            tempReal = inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
         macdValue = prevFast - prevSlow;
         /* Seed the signal EMA with a simple average of the first
          * 'signal period' MACD-line values, accumulated as they are
          * produced.
          */
         prevSignal = 0.0;
         prevSignal += macdValue;
         i = optInSignalPeriod - 1;
         while( i-- > 0 ) {
            tempReal = inReal[today++];
            prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
            macdValue = prevFast - prevSlow;
            prevSignal += macdValue;
         }
         prevSignal = prevSignal / optInSignalPeriod;
      }
      /* Advance everything in lockstep through the unstable period
       * of the signal EMA, up to the first output bar.
       */
      while( today <= startIdx ) {
         tempReal = inReal[today++];
         prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
         prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(signalBeta, prevSignal, signalK * macdValue);
      }
      /* Stable zone: keep advancing in lockstep and write the three
       * outputs.
       */
      signalValue = prevSignal;
      if( optInSignalPeriod == 1 ) {
         signalValue = macdValue;
      }
      outMACD[0 * outStride] = macdValue;
      outMACDSignal[0 * outStride] = signalValue;
      outMACDHist[0 * outStride] = macdValue - signalValue;
      outIdx = 1;
      while( today <= endIdx ) {
         tempReal = inReal[today++];
         prevFast = Math.fma(fastBeta, prevFast, fastK * tempReal);
         prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         macdValue = prevFast - prevSlow;
         prevSignal = Math.fma(signalBeta, prevSignal, signalK * macdValue);
         signalValue = prevSignal;
         if( optInSignalPeriod == 1 ) {
            signalValue = macdValue;
         }
         outMACD[outIdx * outStride] = macdValue;
         outMACDSignal[outIdx * outStride] = signalValue;
         outMACDHist[outIdx * outStride] = macdValue - signalValue;
         outIdx += 1;
      }
      /* All done! Indicate the output limits and return success. */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      sp.prevFast = prevFast;
      sp.prevSlow = prevSlow;
      sp.prevSignal = prevSignal;
      sp.slowK = slowK;
      sp.fastK = fastK;
      sp.signalK = signalK;
      sp.slowBeta = slowBeta;
      sp.fastBeta = fastBeta;
      sp.signalBeta = signalBeta;
      sp.cur_outMACD = outMACD[(outNBElement.value - 1) * outStride];
      sp.cur_outMACDSignal = outMACDSignal[(outNBElement.value - 1) * outStride];
      sp.cur_outMACDHist = outMACDHist[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* macdfixOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MacdfixStream macdfixOpenAndFillInternal( double inReal[], int startIdx, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[] )
   {
      MacdfixStream sp = new MacdfixStream();
      RetCode retCode = macdfixOpenImpl(sp, inReal, startIdx, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInSignalPeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MACDFIX openAndFill", inReal.length, startIdx, macdfixLookback(optInSignalPeriod));
      }
      throw streamFailure("MACDFIX openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind macdfixOpen (composition seam). */
   MacdfixStream macdfixOpenInternal( double inReal[], int startIdx, int optInSignalPeriod )
   {
      MacdfixStream sp = new MacdfixStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outMACD = new double[1];
      double[] sink_outMACDSignal = new double[1];
      double[] sink_outMACDHist = new double[1];
      RetCode retCode = macdfixOpenImpl(sp, inReal, startIdx, optInSignalPeriod, outBegIdx, outNBElement, sink_outMACD, sink_outMACDSignal, sink_outMACDHist, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInSignalPeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MACDFIX open", inReal.length, startIdx, macdfixLookback(optInSignalPeriod));
      }
      throw streamFailure("MACDFIX open", retCode);
   }
   /**
    * Open a live MACDFIX stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#macdfix} at that bar.
    * <p>The history must hold at least {@code macdfixLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MacdfixStream macdfixOpen( double inReal[], int optInSignalPeriod )
   {
      requireArgument("MACDFIX open", "inReal", inReal);
      requireHistory("MACDFIX open", inReal.length);
      return macdfixOpenInternal(inReal, 0, optInSignalPeriod);
   }
   /**
    * {@link Core#macdfixOpen} that also fills the output array(s) bit-identically
    * to {@link Core#macdfix} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MacdfixStream#outRange()}.
    */
   public MacdfixStream macdfixOpenAndFill( double inReal[], int optInSignalPeriod, double outMACD[], double outMACDSignal[], double outMACDHist[] )
   {
      requireArgument("MACDFIX openAndFill", "inReal", inReal);
      requireHistory("MACDFIX openAndFill", inReal.length);
      int guardOutLen = openFillCount("MACDFIX openAndFill", inReal.length, macdfixLookback(optInSignalPeriod));
      requireLength("MACDFIX openAndFill", "outMACD", outMACD, guardOutLen);
      requireLength("MACDFIX openAndFill", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACDFIX openAndFill", "outMACDHist", outMACDHist, guardOutLen);
      if( outMACD == inReal || outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == inReal || outMACDSignal == outMACDHist || outMACDHist == inReal ) {
         throw streamFailure("MACDFIX openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return macdfixOpenAndFillInternal(inReal, 0, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
   }
