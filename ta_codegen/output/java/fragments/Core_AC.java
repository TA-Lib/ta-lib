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
 *  081726 MF,CC  Initial version (#228).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 */

   /**
    * Number of leading input bars {@link Core#ac} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInFastPeriod Number of bars in the short moving average of the
    *        median price (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average of the
    *        median price (default 34; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSignalPeriod Number of bars in the moving average taken over
    *        the oscillator (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int acLookback( int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod )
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
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 5;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return -1;
      }
      /* The oscillator's own window, plus the simple moving average taken over
       * the oscillator itself. Both terms are exactly the lookback of the
       * function they come from, so neither is restated here.
       */
      return aoLookback(optInFastPeriod, optInSlowPeriod) + smaLookback(optInSignalPeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ac}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInFastPeriod Number of bars in the short moving average of the
    *        median price (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average of the
    *        median price (default 34; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSignalPeriod Number of bars in the moving average taken over
    *        the oscillator (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int acDisplayShift( int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, int outputIdx )
   {
      if( acLookback( optInFastPeriod, optInSlowPeriod, optInSignalPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode acImpl( int startIdx,
                   int endIdx,
                   double inHigh[],
                   double inLow[],
                   int optInFastPeriod,
                   int optInSlowPeriod,
                   int optInSignalPeriod,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double sumFast;
      double sumSlow;
      double sumSignal;
      double medianPrice;
      double trailingFast;
      double trailingSlow;
      double trailingOsc;
      double osc;
      double tempReal;
      int i;
      int outIdx;
      int trailingFastIdx;
      int trailingSlowIdx;
      int oscStartIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int fastInterval;
      int slowInterval;
      int signalInterval;
      int fastNext;
      int slowNext;
      int signalNext;
      double t0;
      double t1;
      double t2;
      double t3;
      double[] oscBuffer;
      int oscBuffer_Idx = 0;
      int maxIdx_oscBuffer;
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
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 5;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Bill Williams' Accelerator/Decelerator Oscillator (New Trading
       * Dimensions, 1998): how fast the Awesome Oscillator is itself
       * accelerating, drawn as a zero-centred histogram.
       *
       *    AO_t = SMA(median, fast)_t - SMA(median, slow)_t
       *    AC_t = AO_t - SMA(AO, signal)_t
       *
       * Every leg is a plain SMA, so there is no seeding convention to get wrong
       * and no cross-library divergence of the kind an EMA brings.
       *
       * This is ta_codegen/input/ao/ao.c walking one derived series with a third
       * running sum layered on top: the oscillator is never materialised into an
       * array, it goes straight into a ring of the last `signal` values. The
       * order is the one ta_codegen/input/sma/sma.c uses -- the seed added in
       * index order, then one add of (new value - leaving value) per bar, then
       * the divide by the period -- for all three sums. Each leaving value starts
       * at 0.0, so the first step is the exact add that ends sma.c's seed. That
       * is what makes the composed reference in test_composite.c (TA_AO, TA_SMA
       * and TA_SUB) bit-exact rather than merely close. Any future drift in
       * either path is then a hard failure instead of a tolerance argument.
       *
       * Each total is DIVIDED by its period; it is not multiplied by a
       * precomputed 1/period, for the reason spelled out in ao.c and #117/#118.
       */
      /* This ptr will point on a circular buffer of at least
       * "optInSignalPeriod" element.
       */
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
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
      /* Allocate a circular buffer equal to the requested signal period. */
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      oscBuffer = new double[optInSignalPeriod];
      maxIdx_oscBuffer = (optInSignalPeriod)-1;
      oscBuffer_Idx = 0;
      /* The first bar the oscillator is evaluated on for this call. It trails
       * the first output by the signal window, because that many oscillator
       * values have to exist before their average does.
       */
      oscStartIdx = startIdx - (optInSignalPeriod - 1);
      sumFast = 0.0;
      sumSlow = 0.0;
      sumSignal = 0.0;
      trailingFastIdx = oscStartIdx - (optInFastPeriod - 1);
      trailingSlowIdx = oscStartIdx - (optInSlowPeriod - 1);
      /* Add-up both initial periods, except for the last value.
       *
       * One pass over the longer warm-up window replaces two overlapping passes.
       * A bar inside the shorter window is added to that total as it is reached,
       * so each total still accumulates exactly the same bars in exactly the same
       * ascending order two separate loops would have given it -- which is what
       * keeps each leg bit-identical to the TA_SMA that TA_AO would have called
       * had it been started at oscStartIdx.
       */
      i = startIdx - lookbackTotal;
      while( i < oscStartIdx ) {
         medianPrice = (inHigh[i] + inLow[i]) / 2.0;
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
      trailingOsc = 0.0;
      outIdx = 0;
      fastInterval = 4096;
      while( fastInterval < 32 * optInFastPeriod ) {
         fastInterval <<= 1;
      }
      slowInterval = 4096;
      while( slowInterval < 32 * optInSlowPeriod ) {
         slowInterval <<= 1;
      }
      signalInterval = 4096;
      while( signalInterval < 32 * optInSignalPeriod ) {
         signalInterval <<= 1;
      }
      fastNext = oscStartIdx + fastInterval;
      slowNext = oscStartIdx + slowInterval;
      signalNext = startIdx + signalInterval;
      while( i <= endIdx ) {
         runEndIdx = endIdx;
         if( fastNext <= runEndIdx ) {
            runEndIdx = fastNext - 1;
         }
         if( slowNext <= runEndIdx ) {
            runEndIdx = slowNext - 1;
         }
         if( signalNext <= runEndIdx ) {
            runEndIdx = signalNext - 1;
         }
         if( i < startIdx ) {
            /* Fill the signal ring with the oscillator values that precede the first
             * output. This is the same body as the main loop below minus the store --
             * the window is not full yet, so there is nothing to emit.
             */
            if( startIdx <= runEndIdx ) {
               runEndIdx = startIdx - 1;
            }
            while( i <= runEndIdx ) {
               medianPrice = (inHigh[i] + inLow[i]) / 2.0;
               sumFast += medianPrice - trailingFast;
               sumSlow += medianPrice - trailingSlow;
               osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
               trailingFast = (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
               trailingSlow = (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
               trailingFastIdx = trailingFastIdx + 1;
               trailingSlowIdx = trailingSlowIdx + 1;
               i = i + 1;
               oscBuffer[oscBuffer_Idx] = osc;
               sumSignal += osc;
               oscBuffer_Idx++;
               if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
            }
         } else {
            /* Proceed with the calculation for the requested range.
             * Note that this algorithm allows outReal to be the same
             * buffer as either input.
             */
            while( i <= runEndIdx ) {
               medianPrice = (inHigh[i] + inLow[i]) / 2.0;
               sumFast += medianPrice - trailingFast;
               sumSlow += medianPrice - trailingSlow;
               osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
               trailingFast = (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
               trailingSlow = (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
               trailingFastIdx = trailingFastIdx + 1;
               trailingSlowIdx = trailingSlowIdx + 1;
               i = i + 1;
               /* Today's oscillator enters the signal window at its own slot, and the
                * value leaving that window on the next bar is read only after the ring
                * has advanced onto it.
                */
               oscBuffer[oscBuffer_Idx] = osc;
               sumSignal += osc - trailingOsc;
               tempReal = osc - sumSignal / (double)optInSignalPeriod;
               oscBuffer_Idx++;
               if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
               trailingOsc = oscBuffer[oscBuffer_Idx];
               /* Every input read for this bar is done above, so the store is safe
                * when the caller aliases outReal over inHigh or inLow. Unlike ao.c
                * there is slack here -- the signal window puts both trailing indices
                * at least optInSignalPeriod-1 bars ahead of outIdx, so no reachable
                * parameter makes them collide -- but the order is kept anyway, so
                * that admitting a signal period of 1 would not silently reintroduce
                * the collision ao.c has to guard against.
                */
               outReal[outIdx] = tempReal;
               outIdx = outIdx + 1;
            }
         }
         /* sma.c's re-sum of the previous window, in its order, on each
          * sum's own bars: the oscillator's from oscStartIdx, the signal's from
          * startIdx.
          */
         if( i <= endIdx && i == fastNext ) {
            t0 = trailingFast;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - (optInFastPeriod - 1);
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
            for( j = optInFastPeriod & 3; j > 0; j -= 1 ) {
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
            j = i - (optInSlowPeriod - 1);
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
            for( j = optInSlowPeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSlow = t0 + t1 + (t2 + t3);
            slowNext += slowInterval;
         }
         if( i <= endIdx && i == signalNext ) {
            t0 = oscBuffer[oscBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = oscBuffer_Idx + 1;
            while( j + 3 < optInSignalPeriod ) {
               t1 += oscBuffer[j];
               t2 += oscBuffer[j + 1];
               t3 += oscBuffer[j + 2];
               t0 += oscBuffer[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod ) {
               t1 += oscBuffer[j];
            }
            if( j + 1 < optInSignalPeriod ) {
               t2 += oscBuffer[j + 1];
            }
            if( j + 2 < optInSignalPeriod ) {
               t3 += oscBuffer[j + 2];
            }
            for( j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < oscBuffer_Idx ) {
               t0 += oscBuffer[j];
               t1 += oscBuffer[j + 1];
               t2 += oscBuffer[j + 2];
               t3 += oscBuffer[j + 3];
               j += 4;
            }
            if( j < oscBuffer_Idx ) {
               t0 += oscBuffer[j];
            }
            if( j + 1 < oscBuffer_Idx ) {
               t1 += oscBuffer[j + 1];
            }
            if( j + 2 < oscBuffer_Idx ) {
               t2 += oscBuffer[j + 2];
            }
            for( j = oscBuffer_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSignal = t0 + t1 + (t2 + t3);
            signalNext += signalInterval;
         }
      }
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode acImpl( int startIdx,
                   int endIdx,
                   float inHigh[],
                   float inLow[],
                   int optInFastPeriod,
                   int optInSlowPeriod,
                   int optInSignalPeriod,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double sumFast;
      double sumSlow;
      double sumSignal;
      double medianPrice;
      double trailingFast;
      double trailingSlow;
      double trailingOsc;
      double osc;
      double tempReal;
      int i;
      int outIdx;
      int trailingFastIdx;
      int trailingSlowIdx;
      int oscStartIdx;
      int lookbackTotal;
      int j;
      int runEndIdx;
      int fastInterval;
      int slowInterval;
      int signalInterval;
      int fastNext;
      int slowNext;
      int signalNext;
      double t0;
      double t1;
      double t2;
      double t3;
      double[] oscBuffer;
      int oscBuffer_Idx = 0;
      int maxIdx_oscBuffer;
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
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 5;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      oscBuffer = new double[optInSignalPeriod];
      maxIdx_oscBuffer = (optInSignalPeriod)-1;
      oscBuffer_Idx = 0;
      oscStartIdx = startIdx - (optInSignalPeriod - 1);
      sumFast = 0.0;
      sumSlow = 0.0;
      sumSignal = 0.0;
      trailingFastIdx = oscStartIdx - (optInFastPeriod - 1);
      trailingSlowIdx = oscStartIdx - (optInSlowPeriod - 1);
      i = startIdx - lookbackTotal;
      while( i < oscStartIdx ) {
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
      trailingOsc = 0.0;
      outIdx = 0;
      fastInterval = 4096;
      while( fastInterval < 32 * optInFastPeriod ) {
         fastInterval <<= 1;
      }
      slowInterval = 4096;
      while( slowInterval < 32 * optInSlowPeriod ) {
         slowInterval <<= 1;
      }
      signalInterval = 4096;
      while( signalInterval < 32 * optInSignalPeriod ) {
         signalInterval <<= 1;
      }
      fastNext = oscStartIdx + fastInterval;
      slowNext = oscStartIdx + slowInterval;
      signalNext = startIdx + signalInterval;
      while( i <= endIdx ) {
         runEndIdx = endIdx;
         if( fastNext <= runEndIdx ) {
            runEndIdx = fastNext - 1;
         }
         if( slowNext <= runEndIdx ) {
            runEndIdx = slowNext - 1;
         }
         if( signalNext <= runEndIdx ) {
            runEndIdx = signalNext - 1;
         }
         if( i < startIdx ) {
            if( startIdx <= runEndIdx ) {
               runEndIdx = startIdx - 1;
            }
            while( i <= runEndIdx ) {
               medianPrice = ((double)inHigh[i] + (double)inLow[i]) / 2.0;
               sumFast += medianPrice - trailingFast;
               sumSlow += medianPrice - trailingSlow;
               osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
               trailingFast = ((double)inHigh[trailingFastIdx] + (double)inLow[trailingFastIdx]) / 2.0;
               trailingSlow = ((double)inHigh[trailingSlowIdx] + (double)inLow[trailingSlowIdx]) / 2.0;
               trailingFastIdx = trailingFastIdx + 1;
               trailingSlowIdx = trailingSlowIdx + 1;
               i = i + 1;
               oscBuffer[oscBuffer_Idx] = osc;
               sumSignal += osc;
               oscBuffer_Idx++;
               if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
            }
         } else {
            while( i <= runEndIdx ) {
               medianPrice = ((double)inHigh[i] + (double)inLow[i]) / 2.0;
               sumFast += medianPrice - trailingFast;
               sumSlow += medianPrice - trailingSlow;
               osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
               trailingFast = ((double)inHigh[trailingFastIdx] + (double)inLow[trailingFastIdx]) / 2.0;
               trailingSlow = ((double)inHigh[trailingSlowIdx] + (double)inLow[trailingSlowIdx]) / 2.0;
               trailingFastIdx = trailingFastIdx + 1;
               trailingSlowIdx = trailingSlowIdx + 1;
               i = i + 1;
               oscBuffer[oscBuffer_Idx] = osc;
               sumSignal += osc - trailingOsc;
               tempReal = osc - sumSignal / (double)optInSignalPeriod;
               oscBuffer_Idx++;
               if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
               trailingOsc = oscBuffer[oscBuffer_Idx];
               outReal[outIdx] = tempReal;
               outIdx = outIdx + 1;
            }
         }
         if( i <= endIdx && i == fastNext ) {
            t0 = trailingFast;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - (optInFastPeriod - 1);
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
            for( j = optInFastPeriod & 3; j > 0; j -= 1 ) {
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
            j = i - (optInSlowPeriod - 1);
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
            for( j = optInSlowPeriod & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSlow = t0 + t1 + (t2 + t3);
            slowNext += slowInterval;
         }
         if( i <= endIdx && i == signalNext ) {
            t0 = oscBuffer[oscBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = oscBuffer_Idx + 1;
            while( j + 3 < optInSignalPeriod ) {
               t1 += oscBuffer[j];
               t2 += oscBuffer[j + 1];
               t3 += oscBuffer[j + 2];
               t0 += oscBuffer[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod ) {
               t1 += oscBuffer[j];
            }
            if( j + 1 < optInSignalPeriod ) {
               t2 += oscBuffer[j + 1];
            }
            if( j + 2 < optInSignalPeriod ) {
               t3 += oscBuffer[j + 2];
            }
            for( j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < oscBuffer_Idx ) {
               t0 += oscBuffer[j];
               t1 += oscBuffer[j + 1];
               t2 += oscBuffer[j + 2];
               t3 += oscBuffer[j + 3];
               j += 4;
            }
            if( j < oscBuffer_Idx ) {
               t0 += oscBuffer[j];
            }
            if( j + 1 < oscBuffer_Idx ) {
               t1 += oscBuffer[j + 1];
            }
            if( j + 2 < oscBuffer_Idx ) {
               t2 += oscBuffer[j + 2];
            }
            for( j = oscBuffer_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSignal = t0 + t1 + (t2 + t3);
            signalNext += signalInterval;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Bill Williams' Accelerator/Decelerator Oscillator (<i>New Trading
    * Dimensions</i>, 1998): the rate at which market momentum is itself
    * speeding up or slowing down. Where the Awesome Oscillator (<a
    * href="https://ta-lib.org/functions/ao">{@code AO}</a>) measures momentum,
    * this measures the change in that momentum, by taking the oscillator's
    * distance above or below its own moving average. Because acceleration turns
    * before speed does, the reading changes sign ahead of the oscillator it is
    * built from — it is meant as the early half of a pair, not as a signal on
    * its own. Above zero acceleration is with the bulls, below zero with the
    * bears, and it is drawn as a zero-centred histogram whose colour convention
    * is the bar-to-bar change: rising bars accelerating, falling bars
    * decelerating. Williams' rule of thumb is that two same-coloured bars are
    * what confirms the turn, which is why the sign and the direction matter
    * more than the level. The oscillator is one leg of Williams' Profitunity
    * system, alongside the Awesome Oscillator (<a
    * href="https://ta-lib.org/functions/ao">{@code AO}</a>) and the Alligator.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ac">ta-lib.org/functions/ac</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#acLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInFastPeriod Number of bars in the short moving average of the
    *        median price (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average of the
    *        median price (default 34; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSignalPeriod Number of bars in the moving average taken over
    *        the oscillator (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal Distance of the Awesome Oscillator (<a
    *        href="https://ta-lib.org/functions/ao">{@code AO}</a>) from its own moving
    *        average, centred on zero. Must hold at least
    *        {@code endIdx - max(startIdx, acLookback(...)) + 1} values, and never be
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
    * @see Core#ao
    * @see Core#macd
    * @see Core#medprice
    * @see Core#ppo
    * @see Core#sma
    */
   public OutRange ac( int startIdx,
                       int endIdx,
                       double inHigh[],
                       double inLow[],
                       int optInFastPeriod,
                       int optInSlowPeriod,
                       int optInSignalPeriod,
                       double outReal[] )
   {
      requireIndexRange("AC", startIdx, endIdx);
      int guardStart = clampedStart("AC", startIdx, acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("AC", "inHigh", inHigh, guardInLen);
      requireLength("AC", "inLow", inLow, guardInLen);
      requireLength("AC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = acImpl(startIdx, endIdx, inHigh, inLow, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("AC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Bill Williams' Accelerator/Decelerator Oscillator (<i>New Trading
    * Dimensions</i>, 1998): the rate at which market momentum is itself
    * speeding up or slowing down. Where the Awesome Oscillator (<a
    * href="https://ta-lib.org/functions/ao">{@code AO}</a>) measures momentum,
    * this measures the change in that momentum, by taking the oscillator's
    * distance above or below its own moving average. Because acceleration turns
    * before speed does, the reading changes sign ahead of the oscillator it is
    * built from — it is meant as the early half of a pair, not as a signal on
    * its own. Above zero acceleration is with the bulls, below zero with the
    * bears, and it is drawn as a zero-centred histogram whose colour convention
    * is the bar-to-bar change: rising bars accelerating, falling bars
    * decelerating. Williams' rule of thumb is that two same-coloured bars are
    * what confirms the turn, which is why the sign and the direction matter
    * more than the level. The oscillator is one leg of Williams' Profitunity
    * system, alongside the Awesome Oscillator (<a
    * href="https://ta-lib.org/functions/ao">{@code AO}</a>) and the Alligator.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ac">ta-lib.org/functions/ac</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#acLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInFastPeriod Number of bars in the short moving average of the
    *        median price (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSlowPeriod Number of bars in the long moving average of the
    *        median price (default 34; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param optInSignalPeriod Number of bars in the moving average taken over
    *        the oscillator (default 5; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal Distance of the Awesome Oscillator (<a
    *        href="https://ta-lib.org/functions/ao">{@code AO}</a>) from its own moving
    *        average, centred on zero. Must hold at least
    *        {@code endIdx - max(startIdx, acLookback(...)) + 1} values, and never be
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
    * @see Core#ao
    * @see Core#macd
    * @see Core#medprice
    * @see Core#ppo
    * @see Core#sma
    */
   public OutRange ac( int startIdx,
                       int endIdx,
                       float inHigh[],
                       float inLow[],
                       int optInFastPeriod,
                       int optInSlowPeriod,
                       int optInSignalPeriod,
                       double outReal[] )
   {
      requireIndexRange("AC", startIdx, endIdx);
      int guardStart = clampedStart("AC", startIdx, acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("AC", "inHigh", inHigh, guardInLen);
      requireLength("AC", "inLow", inLow, guardInLen);
      requireLength("AC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = acImpl(startIdx, endIdx, inHigh, inLow, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("AC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using ac_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live AC stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ac} over the same series.
    * Open with {@link Core#acOpen}; there is no close — the handle is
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
   public static final class AcStream {
      private int optInFastPeriod;
      private double optInFastPeriodReal;
      private int optInSlowPeriod;
      private double optInSlowPeriodReal;
      private int optInSignalPeriod;
      private double optInSignalPeriodReal;
      private double sumFast;
      private double sumSlow;
      private double sumSignal;
      private int oscBuffer_Idx;
      private int maxIdx_oscBuffer;
      private int fastIntervalMask;
      private int barsUntilFastResidue;
      private int slowIntervalMask;
      private int barsUntilSlowResidue;
      private int signalIntervalMask;
      private int advancedCount;
      private int ringPos_trailingFastIdx;
      private int ringCap_trailingFastIdx;
      private double[] ring_trailingFastIdx_derived;
      private int ringPos_trailingSlowIdx;
      private int ringCap_trailingSlowIdx;
      private double[] ring_trailingSlowIdx_derived;
      private double[] cb_oscBuffer;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private AcStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ac} reports over the same bars: the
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
            throw failure("AC advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private AcStream( AcStream other ) {
         this.optInFastPeriod = other.optInFastPeriod;
         this.optInFastPeriodReal = other.optInFastPeriodReal;
         this.optInSlowPeriod = other.optInSlowPeriod;
         this.optInSlowPeriodReal = other.optInSlowPeriodReal;
         this.optInSignalPeriod = other.optInSignalPeriod;
         this.optInSignalPeriodReal = other.optInSignalPeriodReal;
         this.sumFast = other.sumFast;
         this.sumSlow = other.sumSlow;
         this.sumSignal = other.sumSignal;
         this.oscBuffer_Idx = other.oscBuffer_Idx;
         this.maxIdx_oscBuffer = other.maxIdx_oscBuffer;
         this.fastIntervalMask = other.fastIntervalMask;
         this.barsUntilFastResidue = other.barsUntilFastResidue;
         this.slowIntervalMask = other.slowIntervalMask;
         this.barsUntilSlowResidue = other.barsUntilSlowResidue;
         this.signalIntervalMask = other.signalIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_trailingFastIdx = other.ringPos_trailingFastIdx;
         this.ringCap_trailingFastIdx = other.ringCap_trailingFastIdx;
         this.ring_trailingFastIdx_derived = other.ring_trailingFastIdx_derived.clone();
         this.ringPos_trailingSlowIdx = other.ringPos_trailingSlowIdx;
         this.ringCap_trailingSlowIdx = other.ringCap_trailingSlowIdx;
         this.ring_trailingSlowIdx_derived = other.ring_trailingSlowIdx_derived.clone();
         this.cb_oscBuffer = other.cb_oscBuffer.clone();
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
            Core.acStepImpl(this, inHigh, inLow);
            this.outRangeCount++;
         } else {
            updateEvent(inHigh, inLow);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.fastIntervalMask) == this.barsUntilFastResidue )
            this.sumFast = acRefresh(this);
         int next = this.outRangeCount + ((this.barsUntilFastResidue + this.advancedCount - this.outRangeCount - 1) & this.fastIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.slowIntervalMask) == this.barsUntilSlowResidue )
            this.sumSlow = acRefresh2(this);
         next = this.outRangeCount + ((this.barsUntilSlowResidue + this.advancedCount - this.outRangeCount - 1) & this.slowIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.signalIntervalMask) == 0 )
            this.sumSignal = acRefresh3(this);
         next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.signalIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inHigh, double inLow ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("AC update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("AC update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         Core.acStepImpl(this, inHigh, inLow);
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
            throw nonFiniteBar("AC peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         AcStream sp = this;
         double fast;
         double slow;
         double signalSum;
         double medianPrice;
         double trailingOsc;
         double osc;
         double tempReal;
         double cur_outReal;
         double sumFast = sp.sumFast;
         double sumSignal = sp.sumSignal;
         double sumSlow = sp.sumSlow;
         medianPrice = (inHigh + inLow) / 2.0;
         fast = sumFast + (medianPrice - sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
         slow = sumSlow + (medianPrice - sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
         osc = fast / sp.optInFastPeriodReal - slow / sp.optInSlowPeriodReal;
         trailingOsc = sp.cb_oscBuffer[sp.oscBuffer_Idx];
         signalSum = sumSignal + (osc - trailingOsc);
         tempReal = osc - signalSum / sp.optInSignalPeriodReal;
         cur_outReal = tempReal;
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
      public AcStream clone() {
         return new AcStream(this);
      }
   }
   private static double acRefresh( AcStream sp )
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

   private static double acRefresh2( AcStream sp )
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

   private static double acRefresh3( AcStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = sp.cb_oscBuffer[sp.oscBuffer_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sp.oscBuffer_Idx + 1;
      while( j + 3 < sp.optInSignalPeriod ) {
         t1 += sp.cb_oscBuffer[j];
         t2 += sp.cb_oscBuffer[j + 1];
         t3 += sp.cb_oscBuffer[j + 2];
         t0 += sp.cb_oscBuffer[j + 3];
         j += 4;
      }
      if( j < sp.optInSignalPeriod ) {
         t1 += sp.cb_oscBuffer[j];
      }
      if( j + 1 < sp.optInSignalPeriod ) {
         t2 += sp.cb_oscBuffer[j + 1];
      }
      if( j + 2 < sp.optInSignalPeriod ) {
         t3 += sp.cb_oscBuffer[j + 2];
      }
      for( j = (sp.optInSignalPeriod - sp.oscBuffer_Idx) & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      j = 0;
      while( j + 3 < sp.oscBuffer_Idx ) {
         t0 += sp.cb_oscBuffer[j];
         t1 += sp.cb_oscBuffer[j + 1];
         t2 += sp.cb_oscBuffer[j + 2];
         t3 += sp.cb_oscBuffer[j + 3];
         j += 4;
      }
      if( j < sp.oscBuffer_Idx ) {
         t0 += sp.cb_oscBuffer[j];
      }
      if( j + 1 < sp.oscBuffer_Idx ) {
         t1 += sp.cb_oscBuffer[j + 1];
      }
      if( j + 2 < sp.oscBuffer_Idx ) {
         t2 += sp.cb_oscBuffer[j + 2];
      }
      for( j = sp.oscBuffer_Idx & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static void acStepImpl( AcStream sp, double inHigh, double inLow )
   {
      double fast;
      double slow;
      double signalSum;
      double medianPrice;
      double trailingOsc;
      double osc;
      double tempReal;
      int ringPosL_trailingFastIdx;
      int ringPosL_trailingSlowIdx;
      int ringCapL_trailingFastIdx;
      int ringCapL_trailingSlowIdx;
      medianPrice = (inHigh + inLow) / 2.0;
      fast = sp.sumFast + (medianPrice - sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
      slow = sp.sumSlow + (medianPrice - sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
      sp.sumFast = fast;
      sp.sumSlow = slow;
      osc = fast / sp.optInFastPeriodReal - slow / sp.optInSlowPeriodReal;
      trailingOsc = sp.cb_oscBuffer[sp.oscBuffer_Idx];
      sp.cb_oscBuffer[sp.oscBuffer_Idx] = osc;
      signalSum = sp.sumSignal + (osc - trailingOsc);
      sp.sumSignal = signalSum;
      tempReal = osc - signalSum / sp.optInSignalPeriodReal;
      sp.cur_outReal = tempReal;
      sp.oscBuffer_Idx = sp.oscBuffer_Idx + 1;
      if( sp.oscBuffer_Idx > sp.maxIdx_oscBuffer ) {
         sp.oscBuffer_Idx = 0;
      }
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
   private RetCode acOpenImpl( AcStream sp, double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double sumFast;
      double fast = 0;
      double sumSlow;
      double slow = 0;
      double sumSignal;
      double signalSum = 0;
      double medianPrice = 0;
      double trailingOsc = 0;
      double osc;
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
      int oscStartIdx;
      int lookbackTotal;
      int fastInterval;
      int slowInterval;
      int signalInterval;
      int barsUntilFast;
      int barsUntilSlow;
      int barsUntilSignal;
      double[] oscBuffer;
      int oscBuffer_Idx = 0;
      int maxIdx_oscBuffer = 0;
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
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 5;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackTotal = acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      oscBuffer = new double[optInSignalPeriod];
      maxIdx_oscBuffer = (optInSignalPeriod)-1;
      oscBuffer_Idx = 0;
      fastInterval = 4096;
      while( fastInterval < 32 * optInFastPeriod ) {
         fastInterval <<= 1;
      }
      slowInterval = 4096;
      while( slowInterval < 32 * optInSlowPeriod ) {
         slowInterval <<= 1;
      }
      signalInterval = 4096;
      while( signalInterval < 32 * optInSignalPeriod ) {
         signalInterval <<= 1;
      }
      oscStartIdx = startIdx - (optInSignalPeriod - 1);
      sumFast = 0.0;
      sumSlow = 0.0;
      sumSignal = 0.0;
      trailingFastIdx = oscStartIdx - (optInFastPeriod - 1);
      trailingSlowIdx = oscStartIdx - (optInSlowPeriod - 1);
      i = startIdx - lookbackTotal;
      while( i <= oscStartIdx ) {
         medianPrice = (inHigh[i] + inLow[i]) / 2.0;
         if( i >= trailingFastIdx ) {
            sumFast += medianPrice;
         }
         if( i >= trailingSlowIdx ) {
            sumSlow += medianPrice;
         }
         i = i + 1;
      }
      osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
      oscBuffer[oscBuffer_Idx] = osc;
      sumSignal += osc;
      oscBuffer_Idx++;
      if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
      barsUntilFast = fastInterval;
      barsUntilSlow = slowInterval;
      /* The oscillator's re-sums count from oscStartIdx, so they run through the
       * bars before the first output too.
       */
      while( i <= startIdx ) {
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
         sumFast += medianPrice - (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
         sumSlow += medianPrice - (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
         osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
         i = i + 1;
         trailingFastIdx = trailingFastIdx + 1;
         trailingSlowIdx = trailingSlowIdx + 1;
         oscBuffer[oscBuffer_Idx] = osc;
         sumSignal += osc;
         oscBuffer_Idx++;
         if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
      }
      outIdx = 0;
      outReal[outIdx * outStride] = osc - sumSignal / (double)optInSignalPeriod;
      outIdx += 1;
      barsUntilSignal = signalInterval;
      /* A stream never runs in place: read each leaving value at its step, and
       * re-sum each total from the values before i on its own bars.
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
         barsUntilSignal -= 1;
         if( barsUntilSignal <= 0 ) {
            barsUntilSignal = signalInterval;
            t0 = oscBuffer[oscBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = oscBuffer_Idx + 1;
            while( j + 3 < optInSignalPeriod ) {
               t1 += oscBuffer[j];
               t2 += oscBuffer[j + 1];
               t3 += oscBuffer[j + 2];
               t0 += oscBuffer[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod ) {
               t1 += oscBuffer[j];
            }
            if( j + 1 < optInSignalPeriod ) {
               t2 += oscBuffer[j + 1];
            }
            if( j + 2 < optInSignalPeriod ) {
               t3 += oscBuffer[j + 2];
            }
            for( j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < oscBuffer_Idx ) {
               t0 += oscBuffer[j];
               t1 += oscBuffer[j + 1];
               t2 += oscBuffer[j + 2];
               t3 += oscBuffer[j + 3];
               j += 4;
            }
            if( j < oscBuffer_Idx ) {
               t0 += oscBuffer[j];
            }
            if( j + 1 < oscBuffer_Idx ) {
               t1 += oscBuffer[j + 1];
            }
            if( j + 2 < oscBuffer_Idx ) {
               t2 += oscBuffer[j + 2];
            }
            for( j = oscBuffer_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSignal = t0 + t1 + (t2 + t3);
         }
         medianPrice = (inHigh[i] + inLow[i]) / 2.0;
         fast = sumFast + (medianPrice - (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0);
         slow = sumSlow + (medianPrice - (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0);
         sumFast = fast;
         sumSlow = slow;
         osc = fast / (double)optInFastPeriod - slow / (double)optInSlowPeriod;
         i = i + 1;
         trailingFastIdx = trailingFastIdx + 1;
         trailingSlowIdx = trailingSlowIdx + 1;
         trailingOsc = oscBuffer[oscBuffer_Idx];
         oscBuffer[oscBuffer_Idx] = osc;
         signalSum = sumSignal + (osc - trailingOsc);
         sumSignal = signalSum;
         tempReal = osc - signalSum / (double)optInSignalPeriod;
         outReal[outIdx * outStride] = tempReal;
         outIdx += 1;
         oscBuffer_Idx++;
         if( oscBuffer_Idx > maxIdx_oscBuffer ) { oscBuffer_Idx = 0; }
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
      int capCb_oscBuffer = maxIdx_oscBuffer + 1;
      if( capCb_oscBuffer > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInFastPeriod = optInFastPeriod;
      sp.optInFastPeriodReal = optInFastPeriod;
      sp.optInSlowPeriod = optInSlowPeriod;
      sp.optInSlowPeriodReal = optInSlowPeriod;
      sp.optInSignalPeriod = optInSignalPeriod;
      sp.optInSignalPeriodReal = optInSignalPeriod;
      sp.sumFast = sumFast;
      sp.sumSlow = sumSlow;
      sp.sumSignal = sumSignal;
      sp.oscBuffer_Idx = oscBuffer_Idx;
      sp.maxIdx_oscBuffer = maxIdx_oscBuffer;
      sp.fastIntervalMask = fastInterval - 1;
      sp.barsUntilFastResidue = (outIdx + barsUntilFast - 1) & (fastInterval - 1);
      sp.slowIntervalMask = slowInterval - 1;
      sp.barsUntilSlowResidue = (outIdx + barsUntilSlow - 1) & (slowInterval - 1);
      sp.signalIntervalMask = signalInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingFastIdx = 0;
      sp.ringCap_trailingFastIdx = cap_trailingFastIdx;
      sp.ring_trailingFastIdx_derived = capRing_trailingFastIdx_derived;
      sp.ringPos_trailingSlowIdx = 0;
      sp.ringCap_trailingSlowIdx = cap_trailingSlowIdx;
      sp.ring_trailingSlowIdx_derived = capRing_trailingSlowIdx_derived;
      sp.cb_oscBuffer = oscBuffer;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* acOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   AcStream acOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      AcStream sp = new AcStream();
      RetCode retCode = acOpenImpl(sp, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("AC openAndFill", inHigh.length, startIdx, acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      }
      throw streamFailure("AC openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind acOpen (composition seam). */
   AcStream acOpenInternal( double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod )
   {
      AcStream sp = new AcStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = acOpenImpl(sp, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("AC open", inHigh.length, startIdx, acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      }
      throw streamFailure("AC open", retCode);
   }
   /**
    * Open a live AC stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ac} at that bar.
    * <p>The history must hold at least {@code acLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public AcStream acOpen( double inHigh[], double inLow[], int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod )
   {
      requireArgument("AC open", "inHigh", inHigh);
      requireHistory("AC open", inHigh.length);
      requireArgument("AC open", "inLow", inLow);
      requireHistoryLength("AC open", "inLow", inLow.length, inHigh.length);
      return acOpenInternal(inHigh, inLow, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
   }
   /**
    * {@link Core#acOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ac} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link AcStream#outRange()}.
    */
   public AcStream acOpenAndFill( double inHigh[], double inLow[], int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod, double outReal[] )
   {
      requireArgument("AC openAndFill", "inHigh", inHigh);
      requireHistory("AC openAndFill", inHigh.length);
      requireArgument("AC openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("AC openAndFill", inHigh.length, acLookback(optInFastPeriod, optInSlowPeriod, optInSignalPeriod));
      requireHistoryLength("AC openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("AC openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow ) {
         throw streamFailure("AC openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return acOpenAndFillInternal(inHigh, inLow, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
   }
