/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100626 KL,CC  Initial version (#479).
 *  101026 MF,CC  The EMA betas stay as the divide wrote them above a
 *                period of 2.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  RSI's 50 once its smoothed total decays below the smallest
 *                normal double (#633).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of the signal total (#690).
 */

   /**
    * Number of leading input bars {@link Core#dosc} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Period of the RSI (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFirstPeriod Period of the first smoothing, applied to the RSI
    *        (default 5; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSecondPeriod Period of the second smoothing, applied to the
    *        first (default 3; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Period of the simple average subtracted from the
    *        smoothed line (default 9; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int doscLookback( int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      if( optInFirstPeriod == Integer.MIN_VALUE ) {
         optInFirstPeriod = 5;
      } else if( optInFirstPeriod < 2 || optInFirstPeriod > 100000 ) {
         return -1;
      }
      if( optInSecondPeriod == Integer.MIN_VALUE ) {
         optInSecondPeriod = 3;
      } else if( optInSecondPeriod < 2 || optInSecondPeriod > 100000 ) {
         return -1;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return -1;
      }
      /* Keep every term a callee's lookback call: that is how DOSC inherits
       * TA_FUNC_UNST_RSI and TA_FUNC_UNST_EMA with no id of its own. The EMA
       * term counts twice, once per smoothing stage.
       */
      return rsiLookback(optInTimePeriod) + emaLookback(optInFirstPeriod) + emaLookback(optInSecondPeriod) + smaLookback(optInSignalPeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#dosc}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Period of the RSI (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFirstPeriod Period of the first smoothing, applied to the RSI
    *        (default 5; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSecondPeriod Period of the second smoothing, applied to the
    *        first (default 3; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Period of the simple average subtracted from the
    *        smoothed line (default 9; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int doscDisplayShift( int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod, int outputIdx )
   {
      if( doscLookback( optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode doscImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     int optInTimePeriod,
                     int optInFirstPeriod,
                     int optInSecondPeriod,
                     int optInSignalPeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double k1;
      double beta1;
      double k2;
      double beta2;
      double invPeriod;
      double prevGain;
      double prevLoss;
      double prevValue;
      double gainDelta;
      double tempValue1;
      double tempValue2;
      double rsiValue;
      double ema1;
      double ema2;
      double sum1;
      double sum2;
      double sumSignal;
      double trailingDS;
      int lookbackTotal;
      int lookbackRSI;
      int lookbackEMA1;
      int lookbackEMA2;
      int skipRSI;
      int today;
      int i;
      int outIdx;
      int rsiBar;
      int nRsi;
      int n1;
      int n2;
      int runEndIdx;
      int resumInterval;
      double t0;
      double t1;
      double t2;
      double t3;
      double[] dsBuffer;
      int dsBuffer_Idx = 0;
      int maxIdx_dsBuffer;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFirstPeriod == Integer.MIN_VALUE ) {
         optInFirstPeriod = 5;
      } else if( optInFirstPeriod < 2 || optInFirstPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSecondPeriod == Integer.MIN_VALUE ) {
         optInSecondPeriod = 3;
      } else if( optInSecondPeriod < 2 || optInSecondPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Constance Brown's "triple smoothed derivative of RSI plotted as a
       * histogram" (MTA Journal, 1994): MACD's histogram construction applied to
       * a double-smoothed RSI.
       *
       *    S1_t   = EMA(RSI(x, t), f)_t
       *    DS_t   = EMA(S1, s)_t
       *    DOSC_t = DS_t - SMA(DS, g)_t
       *
       * The output must stay bit-identical to
       * TA_RSI -> TA_EMA -> TA_EMA -> TA_SMA -> TA_SUB, so every stage keeps its
       * callee's operation order, and every stage boundary is the callee's
       * LOOKBACK, not (period-1): a warm unstable period then folds in.
       *
       * Compare the counters BEFORE subtracting them: the Rust backend renders
       * them usize, where `n = nRsi - skipRSI; if( n >= 0 )` underflows.
       */
      /* This ptr will point on a circular buffer of at least
       * "optInSignalPeriod" element.
       */
      lookbackTotal = doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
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
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      dsBuffer = new double[optInSignalPeriod];
      maxIdx_dsBuffer = (optInSignalPeriod)-1;
      dsBuffer_Idx = 0;
      lookbackRSI = rsiLookback(optInTimePeriod);
      lookbackEMA1 = emaLookback(optInFirstPeriod);
      lookbackEMA2 = emaLookback(optInSecondPeriod);
      /* The RSI values the composed chain never publishes. Derive the count
       * from the lookback, never from TA_GetUnstablePeriod: under the Auto
       * levels it is a function of the period.
       */
      skipRSI = lookbackRSI - optInTimePeriod;
      /* k and beta must sum to exactly 1.0, or a flat input drifts off its
       * level. Each subtraction is exact only from an operand in [0.5,1): at a
       * period of 2 that is k, above it beta. Above it beta stays as the divide
       * wrote it: a register last written by a subtraction costs each FMA
       * reading it one more cycle on Intel P-cores.
       */
      beta1 = (double)(optInFirstPeriod - 1) / (double)(optInFirstPeriod + 1);
      k1 = 1.0 - beta1;
      if( beta1 < 0.5 ) {
         beta1 = 1.0 - k1;
      }
      beta2 = (double)(optInSecondPeriod - 1) / (double)(optInSecondPeriod + 1);
      k2 = 1.0 - beta2;
      if( beta2 < 0.5 ) {
         beta2 = 1.0 - k2;
      }
      ema1 = 0.0;
      ema2 = 0.0;
      sum1 = 0.0;
      sum2 = 0.0;
      sumSignal = 0.0;
      nRsi = 0;
      invPeriod = 1.0 / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      rsiBar = today + optInTimePeriod;
      prevValue = inReal[today];
      prevGain = 0.0;
      prevLoss = 0.0;
      today = today + 1;
      for( i = optInTimePeriod; i > 0; i -= 1 ) {
         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue = tempValue1;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
      }
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      tempValue1 = prevGain + prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 ) {
         rsiValue = 100.0 * (prevGain / tempValue1);
      } else {
         rsiValue = 50.0;
      }
      /* The first-bar seed: each EMA starts on its feeder's first value where
       * the default seeds it. The RSI keeps its own seed and window.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         while( rsiBar < startIdx ) {
            if( nRsi >= skipRSI ) {
               n1 = nRsi - skipRSI;
               if( n1 == 0 ) {
                  ema1 = rsiValue;
               } else {
                  ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
               }
               if( n1 >= lookbackEMA1 ) {
                  n2 = n1 - lookbackEMA1;
                  if( n2 == 0 ) {
                     ema2 = ema1;
                  } else {
                     ema2 = Math.fma(beta2, ema2, k2 * ema1);
                  }
                  if( n2 >= lookbackEMA2 ) {
                     dsBuffer[dsBuffer_Idx] = ema2;
                     sumSignal = sumSignal + ema2;
                     dsBuffer_Idx++;
                     if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
                  }
               }
            }
            nRsi = nRsi + 1;
            tempValue1 = inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            rsiBar = rsiBar + 1;
         }
      } else {
         /* Warm-up. Feeds every RSI value before startIdx through the chain and
          * leaves rsiValue holding startIdx's own. Nothing is emitted here: the
          * first bar whose signal window is full is startIdx, by construction of
          * the lookback.
          */
         while( rsiBar < startIdx ) {
            if( nRsi >= skipRSI ) {
               n1 = nRsi - skipRSI;
               if( n1 < optInFirstPeriod ) {
                  sum1 = sum1 + rsiValue;
                  if( n1 == optInFirstPeriod - 1 ) {
                     ema1 = sum1 / optInFirstPeriod;
                  }
               } else {
                  ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
               }
               if( n1 >= lookbackEMA1 ) {
                  n2 = n1 - lookbackEMA1;
                  if( n2 < optInSecondPeriod ) {
                     sum2 = sum2 + ema1;
                     if( n2 == optInSecondPeriod - 1 ) {
                        ema2 = sum2 / optInSecondPeriod;
                     }
                  } else {
                     ema2 = Math.fma(beta2, ema2, k2 * ema1);
                  }
                  if( n2 >= lookbackEMA2 ) {
                     dsBuffer[dsBuffer_Idx] = ema2;
                     sumSignal = sumSignal + ema2;
                     dsBuffer_Idx++;
                     if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
                  }
               }
            }
            nRsi = nRsi + 1;
            tempValue1 = inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            rsiBar = rsiBar + 1;
         }
      }
      /* The first output. Every stage is past its seed here, even at periods
       * 2/2/2/2, so the store below and the one in the stable loop are
       * unconditional. Keep them so: under a guard, the managed peek frames
       * seed a dead output local.
       */
      ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
      ema2 = Math.fma(beta2, ema2, k2 * ema1);
      dsBuffer[dsBuffer_Idx] = ema2;
      sumSignal = sumSignal + ema2;
      outReal[0] = ema2 - sumSignal / (double)optInSignalPeriod;
      outIdx = 1;
      dsBuffer_Idx++;
      if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
      trailingDS = dsBuffer[dsBuffer_Idx];
      resumInterval = 4096;
      while( resumInterval < 32 * optInSignalPeriod ) {
         resumInterval <<= 1;
      }
      runEndIdx = startIdx + resumInterval - 1;
      /* Stable zone. */
      while( today <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         while( today <= runEndIdx ) {
            tempValue1 = inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
            ema2 = Math.fma(beta2, ema2, k2 * ema1);
            dsBuffer[dsBuffer_Idx] = ema2;
            sumSignal = sumSignal + (ema2 - trailingDS);
            outReal[outIdx] = ema2 - sumSignal / (double)optInSignalPeriod;
            outIdx = outIdx + 1;
            dsBuffer_Idx++;
            if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
            trailingDS = dsBuffer[dsBuffer_Idx];
         }
         /* sma.c's re-sum of the previous window, in its order: the ring's
          * current slot holds the oldest value.
          */
         if( today <= endIdx ) {
            t0 = dsBuffer[dsBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            i = dsBuffer_Idx + 1;
            while( i + 3 < optInSignalPeriod ) {
               t1 += dsBuffer[i];
               t2 += dsBuffer[i + 1];
               t3 += dsBuffer[i + 2];
               t0 += dsBuffer[i + 3];
               i += 4;
            }
            if( i < optInSignalPeriod ) {
               t1 += dsBuffer[i];
            }
            if( i + 1 < optInSignalPeriod ) {
               t2 += dsBuffer[i + 1];
            }
            if( i + 2 < optInSignalPeriod ) {
               t3 += dsBuffer[i + 2];
            }
            for( i = (optInSignalPeriod - dsBuffer_Idx) & 3; i > 0; i -= 1 ) {
               tempValue1 = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempValue1;
            }
            i = 0;
            while( i + 3 < dsBuffer_Idx ) {
               t0 += dsBuffer[i];
               t1 += dsBuffer[i + 1];
               t2 += dsBuffer[i + 2];
               t3 += dsBuffer[i + 3];
               i += 4;
            }
            if( i < dsBuffer_Idx ) {
               t0 += dsBuffer[i];
            }
            if( i + 1 < dsBuffer_Idx ) {
               t1 += dsBuffer[i + 1];
            }
            if( i + 2 < dsBuffer_Idx ) {
               t2 += dsBuffer[i + 2];
            }
            for( i = dsBuffer_Idx & 3; i > 0; i -= 1 ) {
               tempValue1 = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempValue1;
            }
            sumSignal = t0 + t1 + (t2 + t3);
            runEndIdx = today + resumInterval - 1;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode doscImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     int optInTimePeriod,
                     int optInFirstPeriod,
                     int optInSecondPeriod,
                     int optInSignalPeriod,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      double k1;
      double beta1;
      double k2;
      double beta2;
      double invPeriod;
      double prevGain;
      double prevLoss;
      double prevValue;
      double gainDelta;
      double tempValue1;
      double tempValue2;
      double rsiValue;
      double ema1;
      double ema2;
      double sum1;
      double sum2;
      double sumSignal;
      double trailingDS;
      int lookbackTotal;
      int lookbackRSI;
      int lookbackEMA1;
      int lookbackEMA2;
      int skipRSI;
      int today;
      int i;
      int outIdx;
      int rsiBar;
      int nRsi;
      int n1;
      int n2;
      int runEndIdx;
      int resumInterval;
      double t0;
      double t1;
      double t2;
      double t3;
      double[] dsBuffer;
      int dsBuffer_Idx = 0;
      int maxIdx_dsBuffer;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFirstPeriod == Integer.MIN_VALUE ) {
         optInFirstPeriod = 5;
      } else if( optInFirstPeriod < 2 || optInFirstPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSecondPeriod == Integer.MIN_VALUE ) {
         optInSecondPeriod = 3;
      } else if( optInSecondPeriod < 2 || optInSecondPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      dsBuffer = new double[optInSignalPeriod];
      maxIdx_dsBuffer = (optInSignalPeriod)-1;
      dsBuffer_Idx = 0;
      lookbackRSI = rsiLookback(optInTimePeriod);
      lookbackEMA1 = emaLookback(optInFirstPeriod);
      lookbackEMA2 = emaLookback(optInSecondPeriod);
      skipRSI = lookbackRSI - optInTimePeriod;
      beta1 = (double)(optInFirstPeriod - 1) / (double)(optInFirstPeriod + 1);
      k1 = 1.0 - beta1;
      if( beta1 < 0.5 ) {
         beta1 = 1.0 - k1;
      }
      beta2 = (double)(optInSecondPeriod - 1) / (double)(optInSecondPeriod + 1);
      k2 = 1.0 - beta2;
      if( beta2 < 0.5 ) {
         beta2 = 1.0 - k2;
      }
      ema1 = 0.0;
      ema2 = 0.0;
      sum1 = 0.0;
      sum2 = 0.0;
      sumSignal = 0.0;
      nRsi = 0;
      invPeriod = 1.0 / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      rsiBar = today + optInTimePeriod;
      prevValue = (double)inReal[today];
      prevGain = 0.0;
      prevLoss = 0.0;
      today = today + 1;
      for( i = optInTimePeriod; i > 0; i -= 1 ) {
         tempValue1 = (double)inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue = tempValue1;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
      }
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      tempValue1 = prevGain + prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 ) {
         rsiValue = 100.0 * (prevGain / tempValue1);
      } else {
         rsiValue = 50.0;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         while( rsiBar < startIdx ) {
            if( nRsi >= skipRSI ) {
               n1 = nRsi - skipRSI;
               if( n1 == 0 ) {
                  ema1 = rsiValue;
               } else {
                  ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
               }
               if( n1 >= lookbackEMA1 ) {
                  n2 = n1 - lookbackEMA1;
                  if( n2 == 0 ) {
                     ema2 = ema1;
                  } else {
                     ema2 = Math.fma(beta2, ema2, k2 * ema1);
                  }
                  if( n2 >= lookbackEMA2 ) {
                     dsBuffer[dsBuffer_Idx] = ema2;
                     sumSignal = sumSignal + ema2;
                     dsBuffer_Idx++;
                     if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
                  }
               }
            }
            nRsi = nRsi + 1;
            tempValue1 = (double)inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            rsiBar = rsiBar + 1;
         }
      } else {
         while( rsiBar < startIdx ) {
            if( nRsi >= skipRSI ) {
               n1 = nRsi - skipRSI;
               if( n1 < optInFirstPeriod ) {
                  sum1 = sum1 + rsiValue;
                  if( n1 == optInFirstPeriod - 1 ) {
                     ema1 = sum1 / optInFirstPeriod;
                  }
               } else {
                  ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
               }
               if( n1 >= lookbackEMA1 ) {
                  n2 = n1 - lookbackEMA1;
                  if( n2 < optInSecondPeriod ) {
                     sum2 = sum2 + ema1;
                     if( n2 == optInSecondPeriod - 1 ) {
                        ema2 = sum2 / optInSecondPeriod;
                     }
                  } else {
                     ema2 = Math.fma(beta2, ema2, k2 * ema1);
                  }
                  if( n2 >= lookbackEMA2 ) {
                     dsBuffer[dsBuffer_Idx] = ema2;
                     sumSignal = sumSignal + ema2;
                     dsBuffer_Idx++;
                     if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
                  }
               }
            }
            nRsi = nRsi + 1;
            tempValue1 = (double)inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            rsiBar = rsiBar + 1;
         }
      }
      ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
      ema2 = Math.fma(beta2, ema2, k2 * ema1);
      dsBuffer[dsBuffer_Idx] = ema2;
      sumSignal = sumSignal + ema2;
      outReal[0] = ema2 - sumSignal / (double)optInSignalPeriod;
      outIdx = 1;
      dsBuffer_Idx++;
      if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
      trailingDS = dsBuffer[dsBuffer_Idx];
      resumInterval = 4096;
      while( resumInterval < 32 * optInSignalPeriod ) {
         resumInterval <<= 1;
      }
      runEndIdx = startIdx + resumInterval - 1;
      while( today <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         while( today <= runEndIdx ) {
            tempValue1 = (double)inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
            ema2 = Math.fma(beta2, ema2, k2 * ema1);
            dsBuffer[dsBuffer_Idx] = ema2;
            sumSignal = sumSignal + (ema2 - trailingDS);
            outReal[outIdx] = ema2 - sumSignal / (double)optInSignalPeriod;
            outIdx = outIdx + 1;
            dsBuffer_Idx++;
            if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
            trailingDS = dsBuffer[dsBuffer_Idx];
         }
         if( today <= endIdx ) {
            t0 = dsBuffer[dsBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            i = dsBuffer_Idx + 1;
            while( i + 3 < optInSignalPeriod ) {
               t1 += dsBuffer[i];
               t2 += dsBuffer[i + 1];
               t3 += dsBuffer[i + 2];
               t0 += dsBuffer[i + 3];
               i += 4;
            }
            if( i < optInSignalPeriod ) {
               t1 += dsBuffer[i];
            }
            if( i + 1 < optInSignalPeriod ) {
               t2 += dsBuffer[i + 1];
            }
            if( i + 2 < optInSignalPeriod ) {
               t3 += dsBuffer[i + 2];
            }
            for( i = (optInSignalPeriod - dsBuffer_Idx) & 3; i > 0; i -= 1 ) {
               tempValue1 = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempValue1;
            }
            i = 0;
            while( i + 3 < dsBuffer_Idx ) {
               t0 += dsBuffer[i];
               t1 += dsBuffer[i + 1];
               t2 += dsBuffer[i + 2];
               t3 += dsBuffer[i + 3];
               i += 4;
            }
            if( i < dsBuffer_Idx ) {
               t0 += dsBuffer[i];
            }
            if( i + 1 < dsBuffer_Idx ) {
               t1 += dsBuffer[i + 1];
            }
            if( i + 2 < dsBuffer_Idx ) {
               t2 += dsBuffer[i + 2];
            }
            for( i = dsBuffer_Idx & 3; i > 0; i -= 1 ) {
               tempValue1 = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempValue1;
            }
            sumSignal = t0 + t1 + (t2 + t3);
            runEndIdx = today + resumInterval - 1;
         }
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Derivative Oscillator: Wilder's RSI, smoothed by two exponential averages
    * in series, with a simple average of that smoothed line subtracted from it.
    * Constance Brown's reading is that the RSI's own swings are too noisy to
    * time with, so she smooths it twice and then plots the distance from its
    * own average as a histogram — MACD's histogram construction, applied to a
    * smoothed RSI rather than to price. The result is in RSI points, centred on
    * zero: crossings of the zero line mark the turn, and the height measures
    * how far the smoothed RSI has run from its mean.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dosc">ta-lib.org/functions/dosc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Every stage is a function TA-Lib already ships, and the output is identical, bit for bit, to {@code TA_RSI} followed by two {@code TA_EMA} calls, a {@code TA_SMA} and a {@code TA_SUB}. That chain takes five calls and their intermediate buffers; this computes it in one pass without materialising them.</li>
    * <li>Each exponential average is seeded with a simple average of its own first inputs, the same seeding TA-Lib's EMA uses, and the second seeds on what the first publishes. {@code TA_SetUnstablePeriod} on either {@code TA_FUNC_UNST_RSI} or {@code TA_FUNC_UNST_EMA} discards more of that warm-up, and the EMA setting counts twice because there are two exponential stages. Implementations seeding each stage from a single first sample differ over the transient and agree once it decays. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, each is seeded with the first value it is fed instead.</li>
    * <li>The degenerate reading is whatever {@code TA_RSI} answers when neither a gain nor a loss has been seen since the seed. Some other implementations answer 100 there and will disagree over that stretch.</li>
    * <li>The periods are independent: no ordering between the two smoothing periods is required or checked. Swapping them changes the outputs, most at the start: each average is seeded on its own inputs, and that difference decays to rounding level. A signal period of 1 would make the output identically zero, so the minimum is 2.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#doscLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input series, usually the close.
    * @param optInTimePeriod Period of the RSI (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFirstPeriod Period of the first smoothing, applied to the RSI
    *        (default 5; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSecondPeriod Period of the second smoothing, applied to the
    *        first (default 3; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Period of the simple average subtracted from the
    *        smoothed line (default 9; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal Derivative Oscillator, in RSI points, centred on zero. Must
    *        hold at least {@code endIdx - max(startIdx, doscLookback(...)) + 1}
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
    * @see Core#rsi
    * @see Core#stochrsi
    * @see Core#macd
    * @see Core#ac
    */
   public OutRange dosc( int startIdx,
                         int endIdx,
                         double inReal[],
                         int optInTimePeriod,
                         int optInFirstPeriod,
                         int optInSecondPeriod,
                         int optInSignalPeriod,
                         double outReal[] )
   {
      requireIndexRange("DOSC", startIdx, endIdx);
      int guardStart = clampedStart("DOSC", startIdx, doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DOSC", "inReal", inReal, guardInLen);
      requireLength("DOSC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = doscImpl(startIdx, endIdx, inReal, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DOSC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Derivative Oscillator: Wilder's RSI, smoothed by two exponential averages
    * in series, with a simple average of that smoothed line subtracted from it.
    * Constance Brown's reading is that the RSI's own swings are too noisy to
    * time with, so she smooths it twice and then plots the distance from its
    * own average as a histogram — MACD's histogram construction, applied to a
    * smoothed RSI rather than to price. The result is in RSI points, centred on
    * zero: crossings of the zero line mark the turn, and the height measures
    * how far the smoothed RSI has run from its mean.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dosc">ta-lib.org/functions/dosc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Every stage is a function TA-Lib already ships, and the output is identical, bit for bit, to {@code TA_RSI} followed by two {@code TA_EMA} calls, a {@code TA_SMA} and a {@code TA_SUB}. That chain takes five calls and their intermediate buffers; this computes it in one pass without materialising them.</li>
    * <li>Each exponential average is seeded with a simple average of its own first inputs, the same seeding TA-Lib's EMA uses, and the second seeds on what the first publishes. {@code TA_SetUnstablePeriod} on either {@code TA_FUNC_UNST_RSI} or {@code TA_FUNC_UNST_EMA} discards more of that warm-up, and the EMA setting counts twice because there are two exponential stages. Implementations seeding each stage from a single first sample differ over the transient and agree once it decays. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, each is seeded with the first value it is fed instead.</li>
    * <li>The degenerate reading is whatever {@code TA_RSI} answers when neither a gain nor a loss has been seen since the seed. Some other implementations answer 100 there and will disagree over that stretch.</li>
    * <li>The periods are independent: no ordering between the two smoothing periods is required or checked. Swapping them changes the outputs, most at the start: each average is seeded on its own inputs, and that difference decays to rounding level. A signal period of 1 would make the output identically zero, so the minimum is 2.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#doscLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input series, usually the close.
    * @param optInTimePeriod Period of the RSI (default 14; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInFirstPeriod Period of the first smoothing, applied to the RSI
    *        (default 5; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSecondPeriod Period of the second smoothing, applied to the
    *        first (default 3; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Period of the simple average subtracted from the
    *        smoothed line (default 9; range 2..100000; {@code Integer.MIN_VALUE}
    *        selects the default).
    * @param outReal Derivative Oscillator, in RSI points, centred on zero. Must
    *        hold at least {@code endIdx - max(startIdx, doscLookback(...)) + 1}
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
    * @see Core#rsi
    * @see Core#stochrsi
    * @see Core#macd
    * @see Core#ac
    */
   public OutRange dosc( int startIdx,
                         int endIdx,
                         float inReal[],
                         int optInTimePeriod,
                         int optInFirstPeriod,
                         int optInSecondPeriod,
                         int optInSignalPeriod,
                         double outReal[] )
   {
      requireIndexRange("DOSC", startIdx, endIdx);
      int guardStart = clampedStart("DOSC", startIdx, doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DOSC", "inReal", inReal, guardInLen);
      requireLength("DOSC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = doscImpl(startIdx, endIdx, inReal, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DOSC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using dosc_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live DOSC stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#dosc} over the same series.
    * Open with {@link Core#doscOpen}; there is no close — the handle is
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
   public static final class DoscStream {
      private Core core;
      private int optInTimePeriod;
      private int optInFirstPeriod;
      private int optInSecondPeriod;
      private int optInSignalPeriod;
      private double k1;
      private double beta1;
      private double k2;
      private double beta2;
      private double invPeriod;
      private double prevGain;
      private double prevLoss;
      private double prevValue;
      private double ema1;
      private double ema2;
      private double sumSignal;
      private double trailingDS;
      private int dsBuffer_Idx;
      private int maxIdx_dsBuffer;
      private int resumIntervalMask;
      private int advancedCount;
      private double[] cb_dsBuffer;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private DoscStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#dosc} reports over the same bars: the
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
            throw failure("DOSC advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private DoscStream( DoscStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInFirstPeriod = other.optInFirstPeriod;
         this.optInSecondPeriod = other.optInSecondPeriod;
         this.optInSignalPeriod = other.optInSignalPeriod;
         this.k1 = other.k1;
         this.beta1 = other.beta1;
         this.k2 = other.k2;
         this.beta2 = other.beta2;
         this.invPeriod = other.invPeriod;
         this.prevGain = other.prevGain;
         this.prevLoss = other.prevLoss;
         this.prevValue = other.prevValue;
         this.ema1 = other.ema1;
         this.ema2 = other.ema2;
         this.sumSignal = other.sumSignal;
         this.trailingDS = other.trailingDS;
         this.dsBuffer_Idx = other.dsBuffer_Idx;
         this.maxIdx_dsBuffer = other.maxIdx_dsBuffer;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
         this.cb_dsBuffer = other.cb_dsBuffer.clone();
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
      public double update( double inReal ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inReal) ) {
            core.doscStepImpl(this, inReal);
            this.outRangeCount++;
         } else {
            updateEvent(inReal);
         }
         return this.cur_outReal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 )
            this.sumSignal = doscRefresh(this);
         int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inReal ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("DOSC update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("DOSC update", "inReal");
         core.doscStepImpl(this, inReal);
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
      public double peek( double inReal ) {
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("DOSC peek", "inReal");
         DoscStream sp = this;
         double gainDelta;
         double tempValue1;
         double tempValue2;
         double rsiValue;
         double signalSum;
         double cur_outReal;
         double ema1 = sp.ema1;
         double ema2 = sp.ema2;
         double prevGain = sp.prevGain;
         double prevLoss = sp.prevLoss;
         double prevValue = sp.prevValue;
         double sumSignal = sp.sumSignal;
         tempValue1 = inReal;
         tempValue2 = tempValue1 - prevValue;
         prevLoss *= (double)(sp.optInTimePeriod - 1);
         prevGain *= (double)(sp.optInTimePeriod - 1);
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= sp.invPeriod;
         prevGain *= sp.invPeriod;
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            rsiValue = 100.0 * (prevGain / tempValue1);
         } else {
            rsiValue = 50.0;
         }
         ema1 = Math.fma(sp.beta1, ema1, sp.k1 * rsiValue);
         ema2 = Math.fma(sp.beta2, ema2, sp.k2 * ema1);
         signalSum = sumSignal + (ema2 - sp.trailingDS);
         cur_outReal = ema2 - signalSum / (double)sp.optInSignalPeriod;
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
      public DoscStream clone() {
         return new DoscStream(this);
      }
   }
   private static double doscRefresh( DoscStream sp )
   {
      double tempValue1;
      int i;
      double t0;
      double t1;
      double t2;
      double t3;
      t0 = sp.cb_dsBuffer[sp.dsBuffer_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      i = sp.dsBuffer_Idx + 1;
      while( i + 3 < sp.optInSignalPeriod ) {
         t1 += sp.cb_dsBuffer[i];
         t2 += sp.cb_dsBuffer[i + 1];
         t3 += sp.cb_dsBuffer[i + 2];
         t0 += sp.cb_dsBuffer[i + 3];
         i += 4;
      }
      if( i < sp.optInSignalPeriod ) {
         t1 += sp.cb_dsBuffer[i];
      }
      if( i + 1 < sp.optInSignalPeriod ) {
         t2 += sp.cb_dsBuffer[i + 1];
      }
      if( i + 2 < sp.optInSignalPeriod ) {
         t3 += sp.cb_dsBuffer[i + 2];
      }
      for( i = (sp.optInSignalPeriod - sp.dsBuffer_Idx) & 3; i > 0; i -= 1 ) {
         tempValue1 = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempValue1;
      }
      i = 0;
      while( i + 3 < sp.dsBuffer_Idx ) {
         t0 += sp.cb_dsBuffer[i];
         t1 += sp.cb_dsBuffer[i + 1];
         t2 += sp.cb_dsBuffer[i + 2];
         t3 += sp.cb_dsBuffer[i + 3];
         i += 4;
      }
      if( i < sp.dsBuffer_Idx ) {
         t0 += sp.cb_dsBuffer[i];
      }
      if( i + 1 < sp.dsBuffer_Idx ) {
         t1 += sp.cb_dsBuffer[i + 1];
      }
      if( i + 2 < sp.dsBuffer_Idx ) {
         t2 += sp.cb_dsBuffer[i + 2];
      }
      for( i = sp.dsBuffer_Idx & 3; i > 0; i -= 1 ) {
         tempValue1 = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempValue1;
      }
      return t0 + t1 + (t2 + t3);
   }

   private void doscStepImpl( DoscStream sp, double inReal )
   {
      double gainDelta;
      double tempValue1;
      double tempValue2;
      double rsiValue;
      double signalSum;
      tempValue1 = inReal;
      tempValue2 = tempValue1 - sp.prevValue;
      sp.prevValue = tempValue1;
      sp.prevLoss *= (double)(sp.optInTimePeriod - 1);
      sp.prevGain *= (double)(sp.optInTimePeriod - 1);
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      sp.prevGain += gainDelta;
      sp.prevLoss += gainDelta - tempValue2;
      sp.prevLoss *= sp.invPeriod;
      sp.prevGain *= sp.invPeriod;
      tempValue1 = sp.prevGain + sp.prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 ) {
         rsiValue = 100.0 * (sp.prevGain / tempValue1);
      } else {
         rsiValue = 50.0;
      }
      sp.ema1 = Math.fma(sp.beta1, sp.ema1, sp.k1 * rsiValue);
      sp.ema2 = Math.fma(sp.beta2, sp.ema2, sp.k2 * sp.ema1);
      sp.cb_dsBuffer[sp.dsBuffer_Idx] = sp.ema2;
      signalSum = sp.sumSignal + (sp.ema2 - sp.trailingDS);
      sp.sumSignal = signalSum;
      sp.cur_outReal = sp.ema2 - signalSum / (double)sp.optInSignalPeriod;
      sp.dsBuffer_Idx = sp.dsBuffer_Idx + 1;
      if( sp.dsBuffer_Idx > sp.maxIdx_dsBuffer ) {
         sp.dsBuffer_Idx = 0;
      }
      sp.trailingDS = sp.cb_dsBuffer[sp.dsBuffer_Idx];
   }
   private RetCode doscOpenImpl( DoscStream sp, double inReal[], int startIdx, int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double k1;
      double beta1;
      double k2;
      double beta2;
      double invPeriod;
      double prevGain;
      double prevLoss;
      double prevValue;
      double gainDelta = 0;
      double tempValue1;
      double tempValue2 = 0;
      double rsiValue;
      double ema1;
      double ema2;
      double sum1;
      double sum2;
      double sumSignal;
      double signalSum = 0;
      double trailingDS;
      int lookbackTotal;
      int lookbackRSI;
      int lookbackEMA1;
      int lookbackEMA2;
      int skipRSI;
      int today;
      int i;
      int outIdx;
      int rsiBar;
      int nRsi;
      int n1 = 0;
      int n2 = 0;
      int resumInterval;
      int barsUntilResum;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      double[] dsBuffer;
      int dsBuffer_Idx = 0;
      int maxIdx_dsBuffer = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFirstPeriod == Integer.MIN_VALUE ) {
         optInFirstPeriod = 5;
      } else if( optInFirstPeriod < 2 || optInFirstPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSecondPeriod == Integer.MIN_VALUE ) {
         optInSecondPeriod = 3;
      } else if( optInSecondPeriod < 2 || optInSecondPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 2 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackTotal = doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      dsBuffer = new double[optInSignalPeriod];
      maxIdx_dsBuffer = (optInSignalPeriod)-1;
      dsBuffer_Idx = 0;
      lookbackRSI = rsiLookback(optInTimePeriod);
      lookbackEMA1 = emaLookback(optInFirstPeriod);
      lookbackEMA2 = emaLookback(optInSecondPeriod);
      skipRSI = lookbackRSI - optInTimePeriod;
      beta1 = (double)(optInFirstPeriod - 1) / (double)(optInFirstPeriod + 1);
      k1 = 1.0 - beta1;
      if( beta1 < 0.5 ) {
         beta1 = 1.0 - k1;
      }
      beta2 = (double)(optInSecondPeriod - 1) / (double)(optInSecondPeriod + 1);
      k2 = 1.0 - beta2;
      if( beta2 < 0.5 ) {
         beta2 = 1.0 - k2;
      }
      ema1 = 0.0;
      ema2 = 0.0;
      sum1 = 0.0;
      sum2 = 0.0;
      sumSignal = 0.0;
      nRsi = 0;
      invPeriod = 1.0 / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      rsiBar = today + optInTimePeriod;
      prevValue = inReal[today];
      prevGain = 0.0;
      prevLoss = 0.0;
      today = today + 1;
      for( i = optInTimePeriod; i > 0; i -= 1 ) {
         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue = tempValue1;
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
      }
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      tempValue1 = prevGain + prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 ) {
         rsiValue = 100.0 * (prevGain / tempValue1);
      } else {
         rsiValue = 50.0;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         while( rsiBar < startIdx ) {
            if( nRsi >= skipRSI ) {
               n1 = nRsi - skipRSI;
               if( n1 == 0 ) {
                  ema1 = rsiValue;
               } else {
                  ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
               }
               if( n1 >= lookbackEMA1 ) {
                  n2 = n1 - lookbackEMA1;
                  if( n2 == 0 ) {
                     ema2 = ema1;
                  } else {
                     ema2 = Math.fma(beta2, ema2, k2 * ema1);
                  }
                  if( n2 >= lookbackEMA2 ) {
                     dsBuffer[dsBuffer_Idx] = ema2;
                     sumSignal = sumSignal + ema2;
                     dsBuffer_Idx++;
                     if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
                  }
               }
            }
            nRsi = nRsi + 1;
            tempValue1 = inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            rsiBar = rsiBar + 1;
         }
      } else {
         while( rsiBar < startIdx ) {
            if( nRsi >= skipRSI ) {
               n1 = nRsi - skipRSI;
               if( n1 < optInFirstPeriod ) {
                  sum1 = sum1 + rsiValue;
                  if( n1 == optInFirstPeriod - 1 ) {
                     ema1 = sum1 / optInFirstPeriod;
                  }
               } else {
                  ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
               }
               if( n1 >= lookbackEMA1 ) {
                  n2 = n1 - lookbackEMA1;
                  if( n2 < optInSecondPeriod ) {
                     sum2 = sum2 + ema1;
                     if( n2 == optInSecondPeriod - 1 ) {
                        ema2 = sum2 / optInSecondPeriod;
                     }
                  } else {
                     ema2 = Math.fma(beta2, ema2, k2 * ema1);
                  }
                  if( n2 >= lookbackEMA2 ) {
                     dsBuffer[dsBuffer_Idx] = ema2;
                     sumSignal = sumSignal + ema2;
                     dsBuffer_Idx++;
                     if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
                  }
               }
            }
            nRsi = nRsi + 1;
            tempValue1 = inReal[today];
            today = today + 1;
            tempValue2 = tempValue1 - prevValue;
            prevValue = tempValue1;
            prevLoss *= (double)(optInTimePeriod - 1);
            prevGain *= (double)(optInTimePeriod - 1);
            gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
            prevGain += gainDelta;
            prevLoss += gainDelta - tempValue2;
            prevLoss *= invPeriod;
            prevGain *= invPeriod;
            tempValue1 = prevGain + prevLoss;
            if( tempValue1 >= 2.2250738585072014e-308 ) {
               rsiValue = 100.0 * (prevGain / tempValue1);
            } else {
               rsiValue = 50.0;
            }
            rsiBar = rsiBar + 1;
         }
      }
      ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
      ema2 = Math.fma(beta2, ema2, k2 * ema1);
      dsBuffer[dsBuffer_Idx] = ema2;
      sumSignal = sumSignal + ema2;
      outReal[0 * outStride] = ema2 - sumSignal / (double)optInSignalPeriod;
      outIdx = 1;
      dsBuffer_Idx++;
      if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
      trailingDS = dsBuffer[dsBuffer_Idx];
      resumInterval = 4096;
      while( resumInterval < 32 * optInSignalPeriod ) {
         resumInterval <<= 1;
      }
      barsUntilResum = resumInterval;
      while( today <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            t0 = dsBuffer[dsBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            i = dsBuffer_Idx + 1;
            while( i + 3 < optInSignalPeriod ) {
               t1 += dsBuffer[i];
               t2 += dsBuffer[i + 1];
               t3 += dsBuffer[i + 2];
               t0 += dsBuffer[i + 3];
               i += 4;
            }
            if( i < optInSignalPeriod ) {
               t1 += dsBuffer[i];
            }
            if( i + 1 < optInSignalPeriod ) {
               t2 += dsBuffer[i + 1];
            }
            if( i + 2 < optInSignalPeriod ) {
               t3 += dsBuffer[i + 2];
            }
            for( i = (optInSignalPeriod - dsBuffer_Idx) & 3; i > 0; i -= 1 ) {
               tempValue1 = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempValue1;
            }
            i = 0;
            while( i + 3 < dsBuffer_Idx ) {
               t0 += dsBuffer[i];
               t1 += dsBuffer[i + 1];
               t2 += dsBuffer[i + 2];
               t3 += dsBuffer[i + 3];
               i += 4;
            }
            if( i < dsBuffer_Idx ) {
               t0 += dsBuffer[i];
            }
            if( i + 1 < dsBuffer_Idx ) {
               t1 += dsBuffer[i + 1];
            }
            if( i + 2 < dsBuffer_Idx ) {
               t2 += dsBuffer[i + 2];
            }
            for( i = dsBuffer_Idx & 3; i > 0; i -= 1 ) {
               tempValue1 = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempValue1;
            }
            sumSignal = t0 + t1 + (t2 + t3);
         }
         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue = tempValue1;
         prevLoss *= (double)(optInTimePeriod - 1);
         prevGain *= (double)(optInTimePeriod - 1);
         gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain + prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 ) {
            rsiValue = 100.0 * (prevGain / tempValue1);
         } else {
            rsiValue = 50.0;
         }
         ema1 = Math.fma(beta1, ema1, k1 * rsiValue);
         ema2 = Math.fma(beta2, ema2, k2 * ema1);
         dsBuffer[dsBuffer_Idx] = ema2;
         signalSum = sumSignal + (ema2 - trailingDS);
         sumSignal = signalSum;
         outReal[outIdx * outStride] = ema2 - signalSum / (double)optInSignalPeriod;
         outIdx = outIdx + 1;
         dsBuffer_Idx++;
         if( dsBuffer_Idx > maxIdx_dsBuffer ) { dsBuffer_Idx = 0; }
         trailingDS = dsBuffer[dsBuffer_Idx];
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capCb_dsBuffer = maxIdx_dsBuffer + 1;
      if( capCb_dsBuffer > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInFirstPeriod = optInFirstPeriod;
      sp.optInSecondPeriod = optInSecondPeriod;
      sp.optInSignalPeriod = optInSignalPeriod;
      sp.k1 = k1;
      sp.beta1 = beta1;
      sp.k2 = k2;
      sp.beta2 = beta2;
      sp.invPeriod = invPeriod;
      sp.prevGain = prevGain;
      sp.prevLoss = prevLoss;
      sp.prevValue = prevValue;
      sp.ema1 = ema1;
      sp.ema2 = ema2;
      sp.sumSignal = sumSignal;
      sp.trailingDS = trailingDS;
      sp.dsBuffer_Idx = dsBuffer_Idx;
      sp.maxIdx_dsBuffer = maxIdx_dsBuffer;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.cb_dsBuffer = dsBuffer;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* doscOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   DoscStream doscOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      DoscStream sp = new DoscStream(this);
      RetCode retCode = doscOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DOSC openAndFill", inReal.length, startIdx, doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod));
      }
      throw streamFailure("DOSC openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind doscOpen (composition seam). */
   DoscStream doscOpenInternal( double inReal[], int startIdx, int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod )
   {
      DoscStream sp = new DoscStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = doscOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DOSC open", inReal.length, startIdx, doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod));
      }
      throw streamFailure("DOSC open", retCode);
   }
   /**
    * Open a live DOSC stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#dosc} at that bar.
    * <p>The history must hold at least {@code doscLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public DoscStream doscOpen( double inReal[], int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod )
   {
      requireArgument("DOSC open", "inReal", inReal);
      requireHistory("DOSC open", inReal.length);
      return doscOpenInternal(inReal, 0, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod);
   }
   /**
    * {@link Core#doscOpen} that also fills the output array(s) bit-identically
    * to {@link Core#dosc} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link DoscStream#outRange()}.
    */
   public DoscStream doscOpenAndFill( double inReal[], int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod, double outReal[] )
   {
      requireArgument("DOSC openAndFill", "inReal", inReal);
      requireHistory("DOSC openAndFill", inReal.length);
      int guardOutLen = openFillCount("DOSC openAndFill", inReal.length, doscLookback(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod));
      requireLength("DOSC openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("DOSC openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return doscOpenAndFillInternal(inReal, 0, optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
   }
