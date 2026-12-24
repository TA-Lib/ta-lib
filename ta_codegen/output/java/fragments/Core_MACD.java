/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  JPP      JP Pienaar (j.pienaar@mci.co.za)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112400 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  080403 JPP    Fix #767653 for logic when swapping periods.
 *  070526 MF,CC  Speed optimization: compute the two price EMA, the
 *                signal line and the histogram in a single lockstep
 *                pass (bit-exact, no temporary buffers).
 *  080926 MF,CC  Explicit no-smoothing signal at a signal period of 1.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

   /**
    * Number of leading input bars {@link Core#macd} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInFastPeriod Period of the fast EMA (default 12; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Period of the slow EMA (default 26; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalPeriod Smoothing period of the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int macdLookback( int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod )
   {
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return -1;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return -1;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return -1;
      }
      int tempInteger;
      /* The lookback is driven by the signal line output.
       *
       * (must also account for the initial data consume
       *  by the slow period).
       */
      /* Make sure slow is really slower than
       * the fast period! if not, swap...
       */
      if( optInSlowPeriod < optInFastPeriod ) {
         /* swap */
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
      }
      return emaLookback(optInSlowPeriod) + emaLookback(optInSignalPeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#macd}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInFastPeriod Period of the fast EMA (default 12; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Period of the slow EMA (default 26; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalPeriod Smoothing period of the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int macdDisplayShift( int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, int outputIdx )
   {
      if( macdLookback( optInFastPeriod, optInSlowPeriod, optInSignalPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode macdImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     int optInFastPeriod,
                     int optInSlowPeriod,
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
      int tempInteger;
      int lookbackTotal;
      int lookbackSignal;
      int lookbackSlow;
      int fastToday;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == outMACDHist ) {
         return RetCode.BAD_PARAM ;
      }
      /* Make sure slow is really slower than
       * the fast period! if not, swap...
       */
      if( optInSlowPeriod < optInFastPeriod ) {
         /* swap */
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
      }
      /* The fixed 26/12 MACD: k of 0.075 and 0.15, as near as a pair summing
       * to exactly 1.0 comes.
       */
      if( optInSlowPeriod == 0 ) {
         /* Fix 26 */
         optInSlowPeriod = 26;
         slowBeta = 1.0 - 0.075;
      } else {
         slowBeta = (double)(optInSlowPeriod - 1) / (double)(optInSlowPeriod + 1);
      }
      slowK = 1.0 - slowBeta;
      if( slowBeta < 0.5 ) {
         slowBeta = 1.0 - slowK;
      }
      if( optInFastPeriod == 0 ) {
         /* Fix 12 */
         optInFastPeriod = 12;
         fastBeta = 1.0 - 0.15;
      } else {
         fastBeta = (double)(optInFastPeriod - 1) / (double)(optInFastPeriod + 1);
      }
      fastK = 1.0 - fastBeta;
      if( fastBeta < 0.5 ) {
         fastBeta = 1.0 - fastK;
      }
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
      lookbackSlow = emaLookback(optInSlowPeriod);
      lookbackTotal = lookbackSignal + lookbackSlow;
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
       *    the period. The signal EMA's is formed the same way from the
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
          * 'period' price bars, each window placed by that EMA's own
          * lookback, so that the line is TA_EMA(fast) - TA_EMA(slow) to
          * rounding from its first bar. The slow EMA then runs alone to the
          * end of the fast window.
          *
          * ema_lookback(n) - n must never decrease as n grows: a fast
          * window ending before the slow one would skip bars of the fast
          * EMA, and one starting before it would read below the lookback.
          */
         today = startIdx - lookbackTotal;
         tempReal = 0.0;
         i = optInSlowPeriod;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevSlow = tempReal / optInSlowPeriod;
         fastToday = startIdx - lookbackTotal + (lookbackSlow - emaLookback(optInFastPeriod));
         prevFast = 0.0;
         i = optInFastPeriod;
         while( i-- > 0 ) {
            prevFast += inReal[fastToday++];
         }
         prevFast = prevFast / optInFastPeriod;
         while( today < fastToday ) {
            tempReal = inReal[today++];
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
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
   RetCode macdImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     int optInFastPeriod,
                     int optInSlowPeriod,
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
      int tempInteger;
      int lookbackTotal;
      int lookbackSignal;
      int lookbackSlow;
      int fastToday;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == outMACDHist ) {
         return RetCode.BAD_PARAM ;
      }
      if( optInSlowPeriod < optInFastPeriod ) {
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
      }
      if( optInSlowPeriod == 0 ) {
         optInSlowPeriod = 26;
         slowBeta = 1.0 - 0.075;
      } else {
         slowBeta = (double)(optInSlowPeriod - 1) / (double)(optInSlowPeriod + 1);
      }
      slowK = 1.0 - slowBeta;
      if( slowBeta < 0.5 ) {
         slowBeta = 1.0 - slowK;
      }
      if( optInFastPeriod == 0 ) {
         optInFastPeriod = 12;
         fastBeta = 1.0 - 0.15;
      } else {
         fastBeta = (double)(optInFastPeriod - 1) / (double)(optInFastPeriod + 1);
      }
      fastK = 1.0 - fastBeta;
      if( fastBeta < 0.5 ) {
         fastBeta = 1.0 - fastK;
      }
      signalBeta = (double)(optInSignalPeriod - 1) / (double)(optInSignalPeriod + 1);
      signalK = 1.0 - signalBeta;
      if( signalBeta < 0.5 ) {
         signalBeta = 1.0 - signalK;
      }
      lookbackSignal = emaLookback(optInSignalPeriod);
      lookbackSlow = emaLookback(optInSlowPeriod);
      lookbackTotal = lookbackSignal + lookbackSlow;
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
         i = optInSlowPeriod;
         while( i-- > 0 ) {
            tempReal += (double)inReal[today++];
         }
         prevSlow = tempReal / optInSlowPeriod;
         fastToday = startIdx - lookbackTotal + (lookbackSlow - emaLookback(optInFastPeriod));
         prevFast = 0.0;
         i = optInFastPeriod;
         while( i-- > 0 ) {
            prevFast += (double)inReal[fastToday++];
         }
         prevFast = prevFast / optInFastPeriod;
         while( today < fastToday ) {
            tempReal = (double)inReal[today++];
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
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
    * Moving Average Convergence/Divergence: the difference between a fast and a
    * slow EMA of the input, plus an EMA-smoothed signal line and their
    * histogram. MACD crossing its signal line and histogram sign changes flag
    * momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/macd">ta-lib.org/functions/macd</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>If the slow period is set smaller than the fast period, the two are swapped so the slow EMA is always the longer one.</li>
    * <li>A signal period of 1 disables signal-line smoothing: the signal equals the MACD line and the histogram is zero. Before 0.6.5 this parameter value produced misaligned output (issues #48/#59).</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#macdLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input series (typically close)
    * @param optInFastPeriod Period of the fast EMA (default 12; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Period of the slow EMA (default 26; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalPeriod Smoothing period of the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outMACD Fast EMA minus slow EMA. Must hold at least
    *        {@code endIdx - max(startIdx, macdLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outMACDSignal EMA of the MACD line. Must hold at least
    *        {@code endIdx - max(startIdx, macdLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outMACDHist MACD minus signal line. Must hold at least
    *        {@code endIdx - max(startIdx, macdLookback(...)) + 1} values, and never be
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
    * @see Core#macdext
    * @see Core#macdfix
    * @see Core#ema
    * @see Core#apo
    */
   public OutRange macd( int startIdx,
                         int endIdx,
                         double inReal[],
                         int optInFastPeriod,
                         int optInSlowPeriod,
                         int optInSignalPeriod,
                         double outMACD[],
                         double outMACDSignal[],
                         double outMACDHist[] )
   {
      requireIndexRange("MACD", startIdx, endIdx);
      int guardStart = clampedStart("MACD", startIdx, macdLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MACD", "inReal", inReal, guardInLen);
      requireLength("MACD", "outMACD", outMACD, guardOutLen);
      requireLength("MACD", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACD", "outMACDHist", outMACDHist, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = macdImpl(startIdx, endIdx, inReal, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MACD", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Moving Average Convergence/Divergence: the difference between a fast and a
    * slow EMA of the input, plus an EMA-smoothed signal line and their
    * histogram. MACD crossing its signal line and histogram sign changes flag
    * momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/macd">ta-lib.org/functions/macd</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>If the slow period is set smaller than the fast period, the two are swapped so the slow EMA is always the longer one.</li>
    * <li>A signal period of 1 disables signal-line smoothing: the signal equals the MACD line and the histogram is zero. Before 0.6.5 this parameter value produced misaligned output (issues #48/#59).</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#macdLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input series (typically close)
    * @param optInFastPeriod Period of the fast EMA (default 12; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Period of the slow EMA (default 26; range
    *        2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSignalPeriod Smoothing period of the signal line (default 9;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outMACD Fast EMA minus slow EMA. Must hold at least
    *        {@code endIdx - max(startIdx, macdLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outMACDSignal EMA of the MACD line. Must hold at least
    *        {@code endIdx - max(startIdx, macdLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outMACDHist MACD minus signal line. Must hold at least
    *        {@code endIdx - max(startIdx, macdLookback(...)) + 1} values, and never be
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
    * @see Core#macdext
    * @see Core#macdfix
    * @see Core#ema
    * @see Core#apo
    */
   public OutRange macd( int startIdx,
                         int endIdx,
                         float inReal[],
                         int optInFastPeriod,
                         int optInSlowPeriod,
                         int optInSignalPeriod,
                         double outMACD[],
                         double outMACDSignal[],
                         double outMACDHist[] )
   {
      requireIndexRange("MACD", startIdx, endIdx);
      int guardStart = clampedStart("MACD", startIdx, macdLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MACD", "inReal", inReal, guardInLen);
      requireLength("MACD", "outMACD", outMACD, guardOutLen);
      requireLength("MACD", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACD", "outMACDHist", outMACDHist, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = macdImpl(startIdx, endIdx, inReal, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MACD", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MACD stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#macd} over the same series.
    * Open with {@link Core#macdOpen}; there is no close — the handle is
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
   public static final class MacdStream {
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

      private MacdStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#macd} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(MacdOut)} keeps answering the previous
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
            throw failure("MACD advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private MacdStream( MacdStream other ) {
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
       * {@link #value(MacdOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, MacdOut out ) {
         int left = this.left;
         if( left <= 0 ) {
            if( (left & 0x7FFFFFFF) == 0 )
               throw failure("MACD update", RetCode.OUT_OF_RANGE_END_INDEX);
            requireArgument("MACD update", "out", out);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("MACD update", "inReal");
            Core.macdRareStepImpl(this, inReal);
            this.left = left - 1;
            out.macd = this.cur_outMACD;
            out.macdSignal = this.cur_outMACDSignal;
            out.macdHist = this.cur_outMACDHist;
            return;
         }
         requireArgument("MACD update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MACD update", "inReal");
         Core.macdStepImpl(this, inReal);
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
      public void peek( double inReal, MacdOut out ) {
         requireArgument("MACD peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MACD peek", "inReal");
         MacdStream sp = this;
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
      public void value( MacdOut out ) {
         requireArgument("MACD value", "out", out);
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
      public MacdStream clone() {
         return new MacdStream(this);
      }
   }

   /**
    * The outputs of one MACD bar, written by the stream into an object the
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
   public static final class MacdOut {
      /** Fast EMA minus slow EMA. */
      public double macd;
      /** EMA of the MACD line. */
      public double macdSignal;
      /** MACD minus signal line. */
      public double macdHist;
   }
   private static void macdStepImpl( MacdStream sp, double inReal )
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
   private static void macdRareStepImpl( MacdStream sp, double inReal )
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
   private RetCode macdOpenImpl( MacdStream sp, double inReal[], int startIdx, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[], int outStride )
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
      int tempInteger = 0;
      int lookbackTotal;
      int lookbackSignal;
      int lookbackSlow;
      int fastToday = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 12;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 26;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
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
      /* Make sure slow is really slower than
       * the fast period! if not, swap...
       */
      if( optInSlowPeriod < optInFastPeriod ) {
         /* swap */
         tempInteger = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
      }
      /* The fixed 26/12 MACD: k of 0.075 and 0.15, as near as a pair summing
       * to exactly 1.0 comes.
       */
      if( optInSlowPeriod == 0 ) {
         /* Fix 26 */
         optInSlowPeriod = 26;
         slowBeta = 1.0 - 0.075;
      } else {
         slowBeta = (double)(optInSlowPeriod - 1) / (double)(optInSlowPeriod + 1);
      }
      slowK = 1.0 - slowBeta;
      if( slowBeta < 0.5 ) {
         slowBeta = 1.0 - slowK;
      }
      if( optInFastPeriod == 0 ) {
         /* Fix 12 */
         optInFastPeriod = 12;
         fastBeta = 1.0 - 0.15;
      } else {
         fastBeta = (double)(optInFastPeriod - 1) / (double)(optInFastPeriod + 1);
      }
      fastK = 1.0 - fastBeta;
      if( fastBeta < 0.5 ) {
         fastBeta = 1.0 - fastK;
      }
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
      lookbackSlow = emaLookback(optInSlowPeriod);
      lookbackTotal = lookbackSignal + lookbackSlow;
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
       *    the period. The signal EMA's is formed the same way from the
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
          * 'period' price bars, each window placed by that EMA's own
          * lookback, so that the line is TA_EMA(fast) - TA_EMA(slow) to
          * rounding from its first bar. The slow EMA then runs alone to the
          * end of the fast window.
          *
          * ema_lookback(n) - n must never decrease as n grows: a fast
          * window ending before the slow one would skip bars of the fast
          * EMA, and one starting before it would read below the lookback.
          */
         today = startIdx - lookbackTotal;
         tempReal = 0.0;
         i = optInSlowPeriod;
         while( i-- > 0 ) {
            tempReal += inReal[today++];
         }
         prevSlow = tempReal / optInSlowPeriod;
         fastToday = startIdx - lookbackTotal + (lookbackSlow - emaLookback(optInFastPeriod));
         prevFast = 0.0;
         i = optInFastPeriod;
         while( i-- > 0 ) {
            prevFast += inReal[fastToday++];
         }
         prevFast = prevFast / optInFastPeriod;
         while( today < fastToday ) {
            tempReal = inReal[today++];
            prevSlow = Math.fma(slowBeta, prevSlow, slowK * tempReal);
         }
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
   /* macdOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MacdStream macdOpenAndFillInternal( double inReal[], int startIdx, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[] )
   {
      MacdStream sp = new MacdStream();
      RetCode retCode = macdOpenImpl(sp, inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInSignalPeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MACD openAndFill", inReal.length, startIdx, macdLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      }
      throw streamFailure("MACD openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind macdOpen (composition seam). */
   MacdStream macdOpenInternal( double inReal[], int startIdx, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod )
   {
      MacdStream sp = new MacdStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outMACD = new double[1];
      double[] sink_outMACDSignal = new double[1];
      double[] sink_outMACDHist = new double[1];
      RetCode retCode = macdOpenImpl(sp, inReal, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outMACD, sink_outMACDSignal, sink_outMACDHist, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInSignalPeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MACD open", inReal.length, startIdx, macdLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      }
      throw streamFailure("MACD open", retCode);
   }
   /**
    * Open a live MACD stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#macd} at that bar.
    * <p>The history must hold at least {@code macdLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MacdStream macdOpen( double inReal[], int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod )
   {
      requireArgument("MACD open", "inReal", inReal);
      requireHistory("MACD open", inReal.length);
      return macdOpenInternal(inReal, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
   }
   /**
    * {@link Core#macdOpen} that also fills the output array(s) bit-identically
    * to {@link Core#macd} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MacdStream#outRange()}.
    */
   public MacdStream macdOpenAndFill( double inReal[], int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, double outMACD[], double outMACDSignal[], double outMACDHist[] )
   {
      requireArgument("MACD openAndFill", "inReal", inReal);
      requireHistory("MACD openAndFill", inReal.length);
      int guardOutLen = openFillCount("MACD openAndFill", inReal.length, macdLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      requireLength("MACD openAndFill", "outMACD", outMACD, guardOutLen);
      requireLength("MACD openAndFill", "outMACDSignal", outMACDSignal, guardOutLen);
      requireLength("MACD openAndFill", "outMACDHist", outMACDHist, guardOutLen);
      if( outMACD == inReal || outMACD == outMACDSignal || outMACD == outMACDHist || outMACDSignal == inReal || outMACDSignal == outMACDHist || outMACDHist == inReal ) {
         throw streamFailure("MACD openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return macdOpenAndFillInternal(inReal, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
   }
