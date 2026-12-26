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
 *  081626 MF,CC  Initial version (#227).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 */

   /**
    * Number of leading input bars {@link Core#ao} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInFastPeriod Number of bars in the short moving average (default
    *        5; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average (default
    *        34; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int aoLookback( int optInFastPeriod, int optInSlowPeriod )
   {
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 5;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return -1;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 34;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return -1;
      }
      /* The longer of the two windows drives the lookback, and it is the lookback
       * of that window's SMA. There is no swap of an inverted pair, so the max is
       * taken over the periods exactly as the caller gave them.
       */
      return smaLookback(Math.max(optInFastPeriod, optInSlowPeriod)) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ao}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInFastPeriod Number of bars in the short moving average (default
    *        5; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average (default
    *        34; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int aoDisplayShift( int optInFastPeriod, int optInSlowPeriod, int outputIdx )
   {
      if( aoLookback( optInFastPeriod, optInSlowPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode aoImpl( int startIdx,
                   int endIdx,
                   double inHigh[],
                   double inLow[],
                   int optInFastPeriod,
                   int optInSlowPeriod,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double sumFast;
      double sumSlow;
      double medianPrice;
      double trailingFast;
      double trailingSlow;
      double tempReal;
      int i;
      int outIdx;
      int trailingFastIdx;
      int trailingSlowIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int fastInterval;
      int slowInterval;
      int fastNext;
      int slowNext;
      double t0;
      double t1;
      double t2;
      double t3;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 5;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 34;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Bill Williams' Awesome Oscillator (New Trading Dimensions, 1998): the
       * spread between a short and a long simple moving average of the median
       * price, drawn as a zero-centred histogram.
       *
       *    median_t = (high_t + low_t) / 2
       *    AO_t     = SMA(median, fast)_t - SMA(median, slow)_t
       *
       * Both legs are plain SMAs, so there is no seeding convention to get wrong
       * and no cross-library divergence of the kind an EMA brings.
       *
       * This is two copies of ta_codegen/input/sma/sma.c walking one derived
       * series, sharing a single pass: the same running-sum order and the same
       * divide by the period. Each leaving value starts at 0.0, so the first
       * step is the exact add that ends sma.c's seed. Keeping the arithmetic
       * identical is what makes the composed reference in test_composite.c --
       * TA_MEDPRICE, two TA_SMA calls and a TA_SUB -- bit-exact rather than
       * merely close, so any future drift in either path is a hard failure
       * instead of a tolerance argument.
       *
       * In particular each total is DIVIDED by its period; it is not multiplied
       * by a precomputed 1/period. Tulip's ao.c multiplies by per5/per34, which
       * costs it up to one ULP against TA_SMA. Dividing buys the memcmp
       * differential, which is the stronger of the two gates (#117, #118).
       *
       * An inverted pair (fast > slow) is NOT swapped, unlike MACD and APO. The
       * lookback is well defined either way and the result is simply -AO, so the
       * swap would buy nothing and would have to be duplicated in ao_lookback.
       */
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = (int)aoLookback(optInFastPeriod, optInSlowPeriod);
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
      sumFast = 0.0;
      sumSlow = 0.0;
      trailingFastIdx = startIdx - (int)(optInFastPeriod - 1);
      trailingSlowIdx = startIdx - (int)(optInSlowPeriod - 1);
      /* Add-up both initial periods, except for the last value.
       *
       * One pass over the longer warm-up window replaces two overlapping passes.
       * A bar inside the shorter window is added to that total as it is reached,
       * so each total still accumulates exactly the same bars in exactly the same
       * ascending order two separate loops would have given it -- which is what
       * keeps each leg bit-identical to the TA_SMA called with this same startIdx.
       */
      i = startIdx - lookbackTotal;
      while( i < startIdx ) {
         medianPrice = (inHigh[i] + inLow[i]) / 2.0;
         if( i >= trailingFastIdx ) {
            sumFast += medianPrice;
         }
         if( i >= trailingSlowIdx ) {
            sumSlow += medianPrice;
         }
         i = i + 1;
      }
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows outReal to be the same
       * buffer as either input.
       */
      trailingFast = 0.0;
      trailingSlow = 0.0;
      outIdx = 0;
      fastInterval = 4096;
      while( fastInterval < 32 * (int)optInFastPeriod ) {
         fastInterval <<= 1;
      }
      slowInterval = 4096;
      while( slowInterval < 32 * (int)optInSlowPeriod ) {
         slowInterval <<= 1;
      }
      fastNext = startIdx + fastInterval;
      slowNext = startIdx + slowInterval;
      while( i <= endIdx ) {
         runEndIdx = endIdx;
         if( fastNext <= runEndIdx ) {
            runEndIdx = fastNext - 1;
         }
         if( slowNext <= runEndIdx ) {
            runEndIdx = slowNext - 1;
         }
         while( i <= runEndIdx ) {
            medianPrice = (inHigh[i] + inLow[i]) / 2.0;
            sumFast += medianPrice - trailingFast;
            sumSlow += medianPrice - trailingSlow;
            i = i + 1;
            tempReal = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
            /* Read both trailing bars before writing the output. When startIdx is
             * clamped to the lookback the longer window's trailing index equals
             * outIdx exactly, so a store hoisted above this would read back the
             * value it had just overwritten whenever the caller aliases outReal
             * over inHigh or inLow.
             */
            trailingFast = (inHigh[i - (int)optInFastPeriod] + inLow[i - (int)optInFastPeriod]) / 2.0;
            trailingSlow = (inHigh[i - (int)optInSlowPeriod] + inLow[i - (int)optInSlowPeriod]) / 2.0;
            outReal[outIdx] = tempReal;
            outIdx = outIdx + 1;
         }
         /* sma.c's re-sum of the previous window, in its order, on each
          * total's own bars.
          */
         if( i <= endIdx && i == fastNext ) {
            t0 = trailingFast;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - (int)(optInFastPeriod - 1);
            while( j + 3 < i ) {
               t1 += (inHigh[j] + inLow[j]) / 2.0;
               t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
               t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
               t0 += (inHigh[j + 3] + inLow[j + 3]) / 2.0;
               j += 4;
            }
            if( j < i ) {
               t1 += (inHigh[j] + inLow[j]) / 2.0;
            }
            if( j + 1 < i ) {
               t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
            }
            if( j + 2 < i ) {
               t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
            }
            for( j = (int)optInFastPeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumFast = t0 + t1 + (t2 + t3);
            fastNext += fastInterval;
         }
         if( i <= endIdx && i == slowNext ) {
            t0 = trailingSlow;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - (int)(optInSlowPeriod - 1);
            while( j + 3 < i ) {
               t1 += (inHigh[j] + inLow[j]) / 2.0;
               t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
               t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
               t0 += (inHigh[j + 3] + inLow[j + 3]) / 2.0;
               j += 4;
            }
            if( j < i ) {
               t1 += (inHigh[j] + inLow[j]) / 2.0;
            }
            if( j + 1 < i ) {
               t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
            }
            if( j + 2 < i ) {
               t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
            }
            for( j = (int)optInSlowPeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSlow = t0 + t1 + (t2 + t3);
            slowNext += slowInterval;
         }
      }
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode aoImpl( int startIdx,
                   int endIdx,
                   float inHigh[],
                   float inLow[],
                   int optInFastPeriod,
                   int optInSlowPeriod,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double sumFast;
      double sumSlow;
      double medianPrice;
      double trailingFast;
      double trailingSlow;
      double tempReal;
      int i;
      int outIdx;
      int trailingFastIdx;
      int trailingSlowIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int fastInterval;
      int slowInterval;
      int fastNext;
      int slowNext;
      double t0;
      double t1;
      double t2;
      double t3;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 5;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 34;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = (int)aoLookback(optInFastPeriod, optInSlowPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      sumFast = 0.0;
      sumSlow = 0.0;
      trailingFastIdx = startIdx - (int)(optInFastPeriod - 1);
      trailingSlowIdx = startIdx - (int)(optInSlowPeriod - 1);
      i = startIdx - lookbackTotal;
      while( i < startIdx ) {
         medianPrice = ((double)inHigh[i] + (double)inLow[i]) / 2.0;
         if( i >= trailingFastIdx ) {
            sumFast += medianPrice;
         }
         if( i >= trailingSlowIdx ) {
            sumSlow += medianPrice;
         }
         i = i + 1;
      }
      trailingFast = 0.0;
      trailingSlow = 0.0;
      outIdx = 0;
      fastInterval = 4096;
      while( fastInterval < 32 * (int)optInFastPeriod ) {
         fastInterval <<= 1;
      }
      slowInterval = 4096;
      while( slowInterval < 32 * (int)optInSlowPeriod ) {
         slowInterval <<= 1;
      }
      fastNext = startIdx + fastInterval;
      slowNext = startIdx + slowInterval;
      while( i <= endIdx ) {
         runEndIdx = endIdx;
         if( fastNext <= runEndIdx ) {
            runEndIdx = fastNext - 1;
         }
         if( slowNext <= runEndIdx ) {
            runEndIdx = slowNext - 1;
         }
         while( i <= runEndIdx ) {
            medianPrice = ((double)inHigh[i] + (double)inLow[i]) / 2.0;
            sumFast += medianPrice - trailingFast;
            sumSlow += medianPrice - trailingSlow;
            i = i + 1;
            tempReal = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
            trailingFast = ((double)inHigh[i - (int)optInFastPeriod] + (double)inLow[i - (int)optInFastPeriod]) / 2.0;
            trailingSlow = ((double)inHigh[i - (int)optInSlowPeriod] + (double)inLow[i - (int)optInSlowPeriod]) / 2.0;
            outReal[outIdx] = tempReal;
            outIdx = outIdx + 1;
         }
         if( i <= endIdx && i == fastNext ) {
            t0 = trailingFast;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - (int)(optInFastPeriod - 1);
            while( j + 3 < i ) {
               t1 += ((double)inHigh[j] + (double)inLow[j]) / 2.0;
               t2 += ((double)inHigh[j + 1] + (double)inLow[j + 1]) / 2.0;
               t3 += ((double)inHigh[j + 2] + (double)inLow[j + 2]) / 2.0;
               t0 += ((double)inHigh[j + 3] + (double)inLow[j + 3]) / 2.0;
               j += 4;
            }
            if( j < i ) {
               t1 += ((double)inHigh[j] + (double)inLow[j]) / 2.0;
            }
            if( j + 1 < i ) {
               t2 += ((double)inHigh[j + 1] + (double)inLow[j + 1]) / 2.0;
            }
            if( j + 2 < i ) {
               t3 += ((double)inHigh[j + 2] + (double)inLow[j + 2]) / 2.0;
            }
            for( j = (int)optInFastPeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumFast = t0 + t1 + (t2 + t3);
            fastNext += fastInterval;
         }
         if( i <= endIdx && i == slowNext ) {
            t0 = trailingSlow;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - (int)(optInSlowPeriod - 1);
            while( j + 3 < i ) {
               t1 += ((double)inHigh[j] + (double)inLow[j]) / 2.0;
               t2 += ((double)inHigh[j + 1] + (double)inLow[j + 1]) / 2.0;
               t3 += ((double)inHigh[j + 2] + (double)inLow[j + 2]) / 2.0;
               t0 += ((double)inHigh[j + 3] + (double)inLow[j + 3]) / 2.0;
               j += 4;
            }
            if( j < i ) {
               t1 += ((double)inHigh[j] + (double)inLow[j]) / 2.0;
            }
            if( j + 1 < i ) {
               t2 += ((double)inHigh[j + 1] + (double)inLow[j + 1]) / 2.0;
            }
            if( j + 2 < i ) {
               t3 += ((double)inHigh[j + 2] + (double)inLow[j + 2]) / 2.0;
            }
            for( j = (int)optInSlowPeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSlow = t0 + t1 + (t2 + t3);
            slowNext += slowInterval;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * AO measures market momentum as the spread between short and long simple
    * moving averages of the median price. Bill Williams introduced the Awesome
    * Oscillator in <i>New Trading Dimensions</i> (1998). It contrasts what the
    * recent bars have done against a longer stretch of the same market, using
    * the bar midpoint rather than the close so that intrabar range, not the
    * settle, drives the reading. Above zero the short window sits higher than
    * the long one and momentum is with the bulls; below zero it is with the
    * bears. It is drawn as a zero-centred histogram, and the readings that get
    * traded are the zero-line crossings, the twin-peaks divergence, and the run
    * of consecutive same-side bars — which is why the sign and the bar-to-bar
    * change matter more than the level. The oscillator is the first leg of
    * Williams' Profitunity system, alongside the Alligator and the
    * Accelerator/Decelerator (<a
    * href="https://ta-lib.org/functions/ac">{@code AC}</a>).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ao">ta-lib.org/functions/ao</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#aoLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInFastPeriod Number of bars in the short moving average (default
    *        5; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average (default
    *        34; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Spread between the two moving averages, centred on zero.
    *        Must hold at least {@code endIdx - max(startIdx, aoLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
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
    * @see Core#apo
    * @see Core#macd
    * @see Core#medprice
    * @see Core#ppo
    * @see Core#ultosc
    */
   public OutRange ao( int startIdx,
                       int endIdx,
                       double inHigh[],
                       double inLow[],
                       int optInFastPeriod,
                       int optInSlowPeriod,
                       double outReal[] )
   {
      requireIndexRange("AO", startIdx, endIdx);
      int guardStart = clampedStart("AO", startIdx, aoLookback(optInFastPeriod, optInSlowPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("AO", "inHigh", inHigh, guardInLen);
      requireLength("AO", "inLow", inLow, guardInLen);
      requireLength("AO", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = aoImpl(startIdx, endIdx, inHigh, inLow, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("AO", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * AO measures market momentum as the spread between short and long simple
    * moving averages of the median price. Bill Williams introduced the Awesome
    * Oscillator in <i>New Trading Dimensions</i> (1998). It contrasts what the
    * recent bars have done against a longer stretch of the same market, using
    * the bar midpoint rather than the close so that intrabar range, not the
    * settle, drives the reading. Above zero the short window sits higher than
    * the long one and momentum is with the bulls; below zero it is with the
    * bears. It is drawn as a zero-centred histogram, and the readings that get
    * traded are the zero-line crossings, the twin-peaks divergence, and the run
    * of consecutive same-side bars — which is why the sign and the bar-to-bar
    * change matter more than the level. The oscillator is the first leg of
    * Williams' Profitunity system, alongside the Alligator and the
    * Accelerator/Decelerator (<a
    * href="https://ta-lib.org/functions/ac">{@code AC}</a>).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ao">ta-lib.org/functions/ao</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#aoLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInFastPeriod Number of bars in the short moving average (default
    *        5; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average (default
    *        34; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Spread between the two moving averages, centred on zero.
    *        Must hold at least {@code endIdx - max(startIdx, aoLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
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
    * @see Core#apo
    * @see Core#macd
    * @see Core#medprice
    * @see Core#ppo
    * @see Core#ultosc
    */
   public OutRange ao( int startIdx,
                       int endIdx,
                       float inHigh[],
                       float inLow[],
                       int optInFastPeriod,
                       int optInSlowPeriod,
                       double outReal[] )
   {
      requireIndexRange("AO", startIdx, endIdx);
      int guardStart = clampedStart("AO", startIdx, aoLookback(optInFastPeriod, optInSlowPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("AO", "inHigh", inHigh, guardInLen);
      requireLength("AO", "inLow", inLow, guardInLen);
      requireLength("AO", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = aoImpl(startIdx, endIdx, inHigh, inLow, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("AO", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using ao_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live AO stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ao} over the same series.
    * Open with {@link Core#aoOpen}; there is no close — the handle is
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
   public static final class AoStream {
      private int optInFastPeriod;
      private double optInFastPeriodReal;
      private int optInSlowPeriod;
      private double optInSlowPeriodReal;
      private double sumFast;
      private double sumSlow;
      private int fastIntervalMask;
      private int slowIntervalMask;
      private int advancedCount;
      private int ringPos_trailingFastIdx;
      private int ringCap_trailingFastIdx;
      private double[] ring_trailingFastIdx_derived;
      private int ringPos_trailingSlowIdx;
      private int ringCap_trailingSlowIdx;
      private double[] ring_trailingSlowIdx_derived;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private AoStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ao} reports over the same bars: the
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
            throw failure("AO advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private AoStream( AoStream other ) {
         this.optInFastPeriod = other.optInFastPeriod;
         this.optInFastPeriodReal = other.optInFastPeriodReal;
         this.optInSlowPeriod = other.optInSlowPeriod;
         this.optInSlowPeriodReal = other.optInSlowPeriodReal;
         this.sumFast = other.sumFast;
         this.sumSlow = other.sumSlow;
         this.fastIntervalMask = other.fastIntervalMask;
         this.slowIntervalMask = other.slowIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_trailingFastIdx = other.ringPos_trailingFastIdx;
         this.ringCap_trailingFastIdx = other.ringCap_trailingFastIdx;
         this.ring_trailingFastIdx_derived = other.ring_trailingFastIdx_derived.clone();
         this.ringPos_trailingSlowIdx = other.ringPos_trailingSlowIdx;
         this.ringCap_trailingSlowIdx = other.ringCap_trailingSlowIdx;
         this.ring_trailingSlowIdx_derived = other.ring_trailingSlowIdx_derived.clone();
         this.cur_outReal = other.cur_outReal;
         this.nextEvent = other.nextEvent;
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
      public double update( double inHigh, double inLow ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inHigh) && Double.isFinite(inLow) ) {
            Core.aoStepImpl(this, inHigh, inLow);
            this.outRangeCount++;
         } else {
            updateEvent(inHigh, inLow);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.fastIntervalMask) == 0 )
            this.sumFast = aoRefresh(this);
         int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.fastIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.slowIntervalMask) == 0 )
            this.sumSlow = aoRefresh2(this);
         next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.slowIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inHigh, double inLow ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("AO update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("AO update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         Core.aoStepImpl(this, inHigh, inLow);
         this.outRangeCount++;
         runEvents();
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inHigh, double inLow ) {
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("AO peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         AoStream sp = this;
         double fast;
         double slow;
         double medianPrice;
         double cur_outReal;
         double sumFast = sp.sumFast;
         double sumSlow = sp.sumSlow;
         medianPrice = (inHigh + inLow) / 2.0;
         fast = sumFast + (medianPrice - sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
         slow = sumSlow + (medianPrice - sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
         cur_outReal = fast / sp.optInFastPeriodReal - slow / sp.optInSlowPeriodReal;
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
      public AoStream clone() {
         return new AoStream(this);
      }
   }
   private static double aoRefresh( AoStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx];
      for( j = sp.optInFastPeriod - 1; j >= 1; j -= 1 ) {
         tempReal = t0 + sp.ring_trailingFastIdx_derived[(sp.ringPos_trailingFastIdx + sp.ringCap_trailingFastIdx - j >= sp.ringCap_trailingFastIdx) ? sp.ringPos_trailingFastIdx + sp.ringCap_trailingFastIdx - j - sp.ringCap_trailingFastIdx : sp.ringPos_trailingFastIdx + sp.ringCap_trailingFastIdx - j];
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static double aoRefresh2( AoStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int k;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx];
      for( k = sp.optInSlowPeriod - 1; k >= 1; k -= 1 ) {
         tempReal = t0 + sp.ring_trailingSlowIdx_derived[(sp.ringPos_trailingSlowIdx + sp.ringCap_trailingSlowIdx - k >= sp.ringCap_trailingSlowIdx) ? sp.ringPos_trailingSlowIdx + sp.ringCap_trailingSlowIdx - k - sp.ringCap_trailingSlowIdx : sp.ringPos_trailingSlowIdx + sp.ringCap_trailingSlowIdx - k];
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static void aoStepImpl( AoStream sp, double inHigh, double inLow )
   {
      double fast;
      double slow;
      double medianPrice;
      int ringPosL_trailingFastIdx;
      int ringPosL_trailingSlowIdx;
      int ringCapL_trailingFastIdx;
      int ringCapL_trailingSlowIdx;
      medianPrice = (inHigh + inLow) / 2.0;
      fast = sp.sumFast + (medianPrice - sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
      slow = sp.sumSlow + (medianPrice - sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
      sp.sumFast = fast;
      sp.sumSlow = slow;
      sp.cur_outReal = fast / sp.optInFastPeriodReal - slow / sp.optInSlowPeriodReal;
      ringCapL_trailingFastIdx = sp.ringCap_trailingFastIdx;
      ringPosL_trailingFastIdx = sp.ringPos_trailingFastIdx;
      sp.ring_trailingFastIdx_derived[ringPosL_trailingFastIdx] = medianPrice;
      ringPosL_trailingFastIdx = ringPosL_trailingFastIdx + 1;
      ringPosL_trailingFastIdx = ringPosL_trailingFastIdx & (ringPosL_trailingFastIdx - ringCapL_trailingFastIdx >> 31);
      sp.ringPos_trailingFastIdx = ringPosL_trailingFastIdx;
      ringCapL_trailingSlowIdx = sp.ringCap_trailingSlowIdx;
      ringPosL_trailingSlowIdx = sp.ringPos_trailingSlowIdx;
      sp.ring_trailingSlowIdx_derived[ringPosL_trailingSlowIdx] = medianPrice;
      ringPosL_trailingSlowIdx = ringPosL_trailingSlowIdx + 1;
      ringPosL_trailingSlowIdx = ringPosL_trailingSlowIdx & (ringPosL_trailingSlowIdx - ringCapL_trailingSlowIdx >> 31);
      sp.ringPos_trailingSlowIdx = ringPosL_trailingSlowIdx;
   }
   private RetCode aoOpenImpl( AoStream sp, double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double sumFast;
      double fast = 0;
      double sumSlow;
      double slow = 0;
      double medianPrice = 0;
      double tempReal = 0;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      int i;
      int j = 0;
      int k = 0;
      int outIdx;
      int trailingFastIdx;
      int trailingSlowIdx;
      int lookbackTotal;
      int fastInterval;
      int slowInterval;
      int barsUntilFast;
      int barsUntilSlow;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 5;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 34;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackTotal = aoLookback(optInFastPeriod, optInSlowPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      fastInterval = 4096;
      while( fastInterval < 32 * optInFastPeriod ) {
         fastInterval <<= 1;
      }
      slowInterval = 4096;
      while( slowInterval < 32 * optInSlowPeriod ) {
         slowInterval <<= 1;
      }
      sumFast = 0.0;
      sumSlow = 0.0;
      trailingFastIdx = startIdx - (optInFastPeriod - 1);
      trailingSlowIdx = startIdx - (optInSlowPeriod - 1);
      i = startIdx - lookbackTotal;
      while( i <= startIdx ) {
         medianPrice = (inHigh[i] + inLow[i]) / 2.0;
         if( i >= trailingFastIdx ) {
            sumFast += medianPrice;
         }
         if( i >= trailingSlowIdx ) {
            sumSlow += medianPrice;
         }
         i = i + 1;
      }
      outIdx = 0;
      outReal[outIdx * outStride] = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
      outIdx += 1;
      barsUntilFast = fastInterval;
      barsUntilSlow = slowInterval;
      /* A stream never runs in place: read each leaving value at its step, and
       * re-sum each total from the bars before i on its own bars.
       */
      while( i <= endIdx ) {
         barsUntilFast -= 1;
         if( barsUntilFast <= 0 ) {
            barsUntilFast = fastInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
            for( j = i - (optInFastPeriod - 1); j < i; j += 1 ) {
               tempReal = t0 + (inHigh[j] + inLow[j]) / 2.0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumFast = t0 + t1 + (t2 + t3);
         }
         barsUntilSlow -= 1;
         if( barsUntilSlow <= 0 ) {
            barsUntilSlow = slowInterval;
            t0 = 0.0;
            t1 = 0.0;
            t2 = 0.0;
            t3 = (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
            for( k = i - (optInSlowPeriod - 1); k < i; k += 1 ) {
               tempReal = t0 + (inHigh[k] + inLow[k]) / 2.0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSlow = t0 + t1 + (t2 + t3);
         }
         medianPrice = (inHigh[i] + inLow[i]) / 2.0;
         fast = sumFast + (medianPrice - (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0);
         slow = sumSlow + (medianPrice - (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0);
         sumFast = fast;
         sumSlow = slow;
         i = i + 1;
         trailingFastIdx = trailingFastIdx + 1;
         trailingSlowIdx = trailingSlowIdx + 1;
         outReal[outIdx * outStride] = fast / (double)optInFastPeriod - slow / (double)optInSlowPeriod;
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingFastIdx = i - trailingFastIdx;
      if( cap_trailingFastIdx < 1 || cap_trailingFastIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingFastIdx < (int)(optInFastPeriod - 1) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingFastIdx = (cap_trailingFastIdx > 0)? cap_trailingFastIdx : 1;
      double[] capRing_trailingFastIdx_derived = new double[allocN_trailingFastIdx];
      for( int fillJ = historyLen - cap_trailingFastIdx; fillJ < historyLen; fillJ++ ) {
         capRing_trailingFastIdx_derived[fillJ - (historyLen - cap_trailingFastIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
      }
      int cap_trailingSlowIdx = i - trailingSlowIdx;
      if( cap_trailingSlowIdx < 1 || cap_trailingSlowIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingSlowIdx < (int)(optInSlowPeriod - 1) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingSlowIdx = (cap_trailingSlowIdx > 0)? cap_trailingSlowIdx : 1;
      double[] capRing_trailingSlowIdx_derived = new double[allocN_trailingSlowIdx];
      for( int fillJ = historyLen - cap_trailingSlowIdx; fillJ < historyLen; fillJ++ ) {
         capRing_trailingSlowIdx_derived[fillJ - (historyLen - cap_trailingSlowIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
      }
      sp.optInFastPeriod = optInFastPeriod;
      sp.optInFastPeriodReal = optInFastPeriod;
      sp.optInSlowPeriod = optInSlowPeriod;
      sp.optInSlowPeriodReal = optInSlowPeriod;
      sp.sumFast = sumFast;
      sp.sumSlow = sumSlow;
      sp.fastIntervalMask = fastInterval - 1;
      sp.slowIntervalMask = slowInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingFastIdx = 0;
      sp.ringCap_trailingFastIdx = cap_trailingFastIdx;
      sp.ring_trailingFastIdx_derived = capRing_trailingFastIdx_derived;
      sp.ringPos_trailingSlowIdx = 0;
      sp.ringCap_trailingSlowIdx = cap_trailingSlowIdx;
      sp.ring_trailingSlowIdx_derived = capRing_trailingSlowIdx_derived;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* aoOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   AoStream aoOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      AoStream sp = new AoStream();
      RetCode retCode = aoOpenImpl(sp, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("AO openAndFill", inHigh.length, startIdx, aoLookback(optInFastPeriod, optInSlowPeriod));
      }
      throw streamFailure("AO openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind aoOpen (composition seam). */
   AoStream aoOpenInternal( double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod )
   {
      AoStream sp = new AoStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = aoOpenImpl(sp, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("AO open", inHigh.length, startIdx, aoLookback(optInFastPeriod, optInSlowPeriod));
      }
      throw streamFailure("AO open", retCode);
   }
   /**
    * Open a live AO stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ao} at that bar.
    * <p>The history must hold at least {@code aoLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public AoStream aoOpen( double inHigh[], double inLow[], int optInFastPeriod, int optInSlowPeriod )
   {
      requireArgument("AO open", "inHigh", inHigh);
      requireHistory("AO open", inHigh.length);
      requireArgument("AO open", "inLow", inLow);
      requireHistoryLength("AO open", "inLow", inLow.length, inHigh.length);
      return aoOpenInternal(inHigh, inLow, 0, optInFastPeriod, optInSlowPeriod);
   }
   /**
    * {@link Core#aoOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ao} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link AoStream#outRange()}.
    */
   public AoStream aoOpenAndFill( double inHigh[], double inLow[], int optInFastPeriod, int optInSlowPeriod, double outReal[] )
   {
      requireArgument("AO openAndFill", "inHigh", inHigh);
      requireHistory("AO openAndFill", inHigh.length);
      requireArgument("AO openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("AO openAndFill", inHigh.length, aoLookback(optInFastPeriod, optInSlowPeriod));
      requireHistoryLength("AO openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("AO openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow ) {
         throw streamFailure("AO openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return aoOpenAndFillInternal(inHigh, inLow, 0, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
   }
