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
 *  092926 MF,CC  First version (#472).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

   /**
    * Number of leading input bars {@link Core#kst} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInROC1Period Rate-of-change period of leg 1 (weight 1) (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC2Period Rate-of-change period of leg 2 (weight 2) (default
    *        15; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC3Period Rate-of-change period of leg 3 (weight 3) (default
    *        20; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC4Period Rate-of-change period of leg 4 (weight 4) (default
    *        30; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSMA1Period Simple-moving-average period smoothing leg 1
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA2Period Simple-moving-average period smoothing leg 2
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA3Period Simple-moving-average period smoothing leg 3
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA4Period Simple-moving-average period smoothing leg 4
    *        (default 15; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Simple-moving-average period of the signal line
    *        (default 9; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int kstLookback( int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod )
   {
      if( optInROC1Period == Integer.MIN_VALUE ) {
         optInROC1Period = 10;
      } else if( optInROC1Period < 1 || optInROC1Period > 100000 ) {
         return -1;
      }
      if( optInROC2Period == Integer.MIN_VALUE ) {
         optInROC2Period = 15;
      } else if( optInROC2Period < 1 || optInROC2Period > 100000 ) {
         return -1;
      }
      if( optInROC3Period == Integer.MIN_VALUE ) {
         optInROC3Period = 20;
      } else if( optInROC3Period < 1 || optInROC3Period > 100000 ) {
         return -1;
      }
      if( optInROC4Period == Integer.MIN_VALUE ) {
         optInROC4Period = 30;
      } else if( optInROC4Period < 1 || optInROC4Period > 100000 ) {
         return -1;
      }
      if( optInSMA1Period == Integer.MIN_VALUE ) {
         optInSMA1Period = 10;
      } else if( optInSMA1Period < 1 || optInSMA1Period > 100000 ) {
         return -1;
      }
      if( optInSMA2Period == Integer.MIN_VALUE ) {
         optInSMA2Period = 10;
      } else if( optInSMA2Period < 1 || optInSMA2Period > 100000 ) {
         return -1;
      }
      if( optInSMA3Period == Integer.MIN_VALUE ) {
         optInSMA3Period = 10;
      } else if( optInSMA3Period < 1 || optInSMA3Period > 100000 ) {
         return -1;
      }
      if( optInSMA4Period == Integer.MIN_VALUE ) {
         optInSMA4Period = 15;
      } else if( optInSMA4Period < 1 || optInSMA4Period > 100000 ) {
         return -1;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return -1;
      }
      int legMax;
      int leg;
      legMax = optInROC1Period + optInSMA1Period - 1;
      leg = optInROC2Period + optInSMA2Period - 1;
      if( leg > legMax ) {
         legMax = leg;
      }
      leg = optInROC3Period + optInSMA3Period - 1;
      if( leg > legMax ) {
         legMax = leg;
      }
      leg = optInROC4Period + optInSMA4Period - 1;
      if( leg > legMax ) {
         legMax = leg;
      }
      return legMax + optInSignalPeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#kst}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInROC1Period Rate-of-change period of leg 1 (weight 1) (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC2Period Rate-of-change period of leg 2 (weight 2) (default
    *        15; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC3Period Rate-of-change period of leg 3 (weight 3) (default
    *        20; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC4Period Rate-of-change period of leg 4 (weight 4) (default
    *        30; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSMA1Period Simple-moving-average period smoothing leg 1
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA2Period Simple-moving-average period smoothing leg 2
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA3Period Simple-moving-average period smoothing leg 3
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA4Period Simple-moving-average period smoothing leg 4
    *        (default 15; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Simple-moving-average period of the signal line
    *        (default 9; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int kstDisplayShift( int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod, int outputIdx )
   {
      if( kstLookback( optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 2 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode kstImpl( int startIdx,
                    int endIdx,
                    double inReal[],
                    int optInROC1Period,
                    int optInROC2Period,
                    int optInROC3Period,
                    int optInROC4Period,
                    int optInSMA1Period,
                    int optInSMA2Period,
                    int optInSMA3Period,
                    int optInSMA4Period,
                    int optInSignalPeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outKST[],
                    double outKSTSignal[] )
   {
      int outIdx;
      int inIdx;
      int lookbackTotal;
      int sigStart;
      int den1;
      int den2;
      int den3;
      int den4;
      double prior;
      double roc;
      double kst;
      double sig;
      double total1;
      double total2;
      double total3;
      double total4;
      double sigTotal;
      double rcma1;
      double rcma2;
      double rcma3;
      double rcma4;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      int runEndIdx;
      int interval1;
      int interval2;
      int interval3;
      int interval4;
      int sigInterval;
      int next1;
      int next2;
      int next3;
      int next4;
      int sigNext;
      double[] ring1;
      int ring1_Idx = 0;
      int maxIdx_ring1;
      double[] ring2;
      int ring2_Idx = 0;
      int maxIdx_ring2;
      double[] ring3;
      int ring3_Idx = 0;
      int maxIdx_ring3;
      double[] ring4;
      int ring4_Idx = 0;
      int maxIdx_ring4;
      double[] sigRing;
      int sigRing_Idx = 0;
      int maxIdx_sigRing;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInROC1Period == Integer.MIN_VALUE ) {
         optInROC1Period = 10;
      } else if( optInROC1Period < 1 || optInROC1Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC2Period == Integer.MIN_VALUE ) {
         optInROC2Period = 15;
      } else if( optInROC2Period < 1 || optInROC2Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC3Period == Integer.MIN_VALUE ) {
         optInROC3Period = 20;
      } else if( optInROC3Period < 1 || optInROC3Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC4Period == Integer.MIN_VALUE ) {
         optInROC4Period = 30;
      } else if( optInROC4Period < 1 || optInROC4Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA1Period == Integer.MIN_VALUE ) {
         optInSMA1Period = 10;
      } else if( optInSMA1Period < 1 || optInSMA1Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA2Period == Integer.MIN_VALUE ) {
         optInSMA2Period = 10;
      } else if( optInSMA2Period < 1 || optInSMA2Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA3Period == Integer.MIN_VALUE ) {
         optInSMA3Period = 10;
      } else if( optInSMA3Period < 1 || optInSMA3Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA4Period == Integer.MIN_VALUE ) {
         optInSMA4Period = 15;
      } else if( optInSMA4Period < 1 || optInSMA4Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outKST == outKSTSignal ) {
         return RetCode.BAD_PARAM ;
      }
      /* Bit-exact with TA_ROC per leg into TA_SMA, each SMA called at the start
       * its consumer needs: keep sma.c's running-sum order in every sum, its
       * copy at period 1, and the left-to-right weighted sum, or the composite
       * differential stops being exact. The slot each sum's first step reads
       * holds 0.0, so that step is the exact add that ends sma.c's seed. Each
       * ring holds its stage's last SMA-period values, so the only inputs read
       * are the current bar and each leg's lagged denominator, both at or after
       * the slot the outputs write: outKST or outKSTSignal may alias inReal.
       */
      lookbackTotal = kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInSMA1Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring1 = new double[optInSMA1Period];
      maxIdx_ring1 = (optInSMA1Period)-1;
      ring1_Idx = 0;
      if( optInSMA2Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring2 = new double[optInSMA2Period];
      maxIdx_ring2 = (optInSMA2Period)-1;
      ring2_Idx = 0;
      if( optInSMA3Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring3 = new double[optInSMA3Period];
      maxIdx_ring3 = (optInSMA3Period)-1;
      ring3_Idx = 0;
      if( optInSMA4Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring4 = new double[optInSMA4Period];
      maxIdx_ring4 = (optInSMA4Period)-1;
      ring4_Idx = 0;
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sigRing = new double[optInSignalPeriod];
      maxIdx_sigRing = (optInSignalPeriod)-1;
      sigRing_Idx = 0;
      sigStart = startIdx - (optInSignalPeriod - 1);
      sigTotal = 0.0;
      total4 = sigTotal;
      total3 = total4;
      total2 = total3;
      total1 = total2;
      inIdx = sigStart - (optInSMA1Period - 1);
      den1 = inIdx - optInROC1Period;
      while( inIdx < sigStart ) {
         prior = inReal[den1];
         den1 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total1 += roc;
         ring1[ring1_Idx] = roc;
         ring1_Idx++;
         if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
         inIdx += 1;
      }
      ring1[ring1_Idx] = 0.0;
      inIdx = sigStart - (optInSMA2Period - 1);
      den2 = inIdx - optInROC2Period;
      while( inIdx < sigStart ) {
         prior = inReal[den2];
         den2 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total2 += roc;
         ring2[ring2_Idx] = roc;
         ring2_Idx++;
         if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
         inIdx += 1;
      }
      ring2[ring2_Idx] = 0.0;
      inIdx = sigStart - (optInSMA3Period - 1);
      den3 = inIdx - optInROC3Period;
      while( inIdx < sigStart ) {
         prior = inReal[den3];
         den3 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total3 += roc;
         ring3[ring3_Idx] = roc;
         ring3_Idx++;
         if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
         inIdx += 1;
      }
      ring3[ring3_Idx] = 0.0;
      inIdx = sigStart - (optInSMA4Period - 1);
      den4 = inIdx - optInROC4Period;
      while( inIdx < sigStart ) {
         prior = inReal[den4];
         den4 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total4 += roc;
         ring4[ring4_Idx] = roc;
         ring4_Idx++;
         if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
         inIdx += 1;
      }
      ring4[ring4_Idx] = 0.0;
      interval1 = 4096;
      while( interval1 < 32 * optInSMA1Period ) {
         interval1 <<= 1;
      }
      interval2 = 4096;
      while( interval2 < 32 * optInSMA2Period ) {
         interval2 <<= 1;
      }
      interval3 = 4096;
      while( interval3 < 32 * optInSMA3Period ) {
         interval3 <<= 1;
      }
      interval4 = 4096;
      while( interval4 < 32 * optInSMA4Period ) {
         interval4 <<= 1;
      }
      sigInterval = 4096;
      while( sigInterval < 32 * optInSignalPeriod ) {
         sigInterval <<= 1;
      }
      next1 = sigStart + interval1;
      next2 = sigStart + interval2;
      next3 = sigStart + interval3;
      next4 = sigStart + interval4;
      sigNext = startIdx + sigInterval;
      /* Each sum re-sums as sma.c does, counting from its own first output:
       * the legs' from sigStart, the signal's from startIdx.
       */
      inIdx = sigStart;
      while( inIdx < startIdx ) {
         runEndIdx = startIdx - 1;
         if( next1 <= runEndIdx ) {
            runEndIdx = next1 - 1;
         }
         if( next2 <= runEndIdx ) {
            runEndIdx = next2 - 1;
         }
         if( next3 <= runEndIdx ) {
            runEndIdx = next3 - 1;
         }
         if( next4 <= runEndIdx ) {
            runEndIdx = next4 - 1;
         }
         while( inIdx <= runEndIdx ) {
            prior = inReal[den1];
            den1 += 1;
            roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total1 += roc - ring1[ring1_Idx];
            rcma1 = (optInSMA1Period == 1) ? roc : total1 / (double)optInSMA1Period;
            ring1[ring1_Idx] = roc;
            ring1_Idx++;
            if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
            prior = inReal[den2];
            den2 += 1;
            roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total2 += roc - ring2[ring2_Idx];
            rcma2 = (optInSMA2Period == 1) ? roc : total2 / (double)optInSMA2Period;
            ring2[ring2_Idx] = roc;
            ring2_Idx++;
            if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
            prior = inReal[den3];
            den3 += 1;
            roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total3 += roc - ring3[ring3_Idx];
            rcma3 = (optInSMA3Period == 1) ? roc : total3 / (double)optInSMA3Period;
            ring3[ring3_Idx] = roc;
            ring3_Idx++;
            if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
            prior = inReal[den4];
            den4 += 1;
            roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total4 += roc - ring4[ring4_Idx];
            rcma4 = (optInSMA4Period == 1) ? roc : total4 / (double)optInSMA4Period;
            ring4[ring4_Idx] = roc;
            ring4_Idx++;
            if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
            kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
            sigTotal += kst;
            sigRing[sigRing_Idx] = kst;
            sigRing_Idx++;
            if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
            inIdx += 1;
         }
         if( inIdx <= endIdx && inIdx == next1 ) {
            t0 = ring1[ring1_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring1_Idx + 1;
            while( j + 3 < optInSMA1Period ) {
               t1 += ring1[j];
               t2 += ring1[j + 1];
               t3 += ring1[j + 2];
               t0 += ring1[j + 3];
               j += 4;
            }
            if( j < optInSMA1Period ) {
               t1 += ring1[j];
            }
            if( j + 1 < optInSMA1Period ) {
               t2 += ring1[j + 1];
            }
            if( j + 2 < optInSMA1Period ) {
               t3 += ring1[j + 2];
            }
            for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring1_Idx ) {
               t0 += ring1[j];
               t1 += ring1[j + 1];
               t2 += ring1[j + 2];
               t3 += ring1[j + 3];
               j += 4;
            }
            if( j < ring1_Idx ) {
               t0 += ring1[j];
            }
            if( j + 1 < ring1_Idx ) {
               t1 += ring1[j + 1];
            }
            if( j + 2 < ring1_Idx ) {
               t2 += ring1[j + 2];
            }
            for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total1 = t0 + t1 + (t2 + t3);
            next1 += interval1;
         }
         if( inIdx <= endIdx && inIdx == next2 ) {
            t0 = ring2[ring2_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring2_Idx + 1;
            while( j + 3 < optInSMA2Period ) {
               t1 += ring2[j];
               t2 += ring2[j + 1];
               t3 += ring2[j + 2];
               t0 += ring2[j + 3];
               j += 4;
            }
            if( j < optInSMA2Period ) {
               t1 += ring2[j];
            }
            if( j + 1 < optInSMA2Period ) {
               t2 += ring2[j + 1];
            }
            if( j + 2 < optInSMA2Period ) {
               t3 += ring2[j + 2];
            }
            for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring2_Idx ) {
               t0 += ring2[j];
               t1 += ring2[j + 1];
               t2 += ring2[j + 2];
               t3 += ring2[j + 3];
               j += 4;
            }
            if( j < ring2_Idx ) {
               t0 += ring2[j];
            }
            if( j + 1 < ring2_Idx ) {
               t1 += ring2[j + 1];
            }
            if( j + 2 < ring2_Idx ) {
               t2 += ring2[j + 2];
            }
            for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total2 = t0 + t1 + (t2 + t3);
            next2 += interval2;
         }
         if( inIdx <= endIdx && inIdx == next3 ) {
            t0 = ring3[ring3_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring3_Idx + 1;
            while( j + 3 < optInSMA3Period ) {
               t1 += ring3[j];
               t2 += ring3[j + 1];
               t3 += ring3[j + 2];
               t0 += ring3[j + 3];
               j += 4;
            }
            if( j < optInSMA3Period ) {
               t1 += ring3[j];
            }
            if( j + 1 < optInSMA3Period ) {
               t2 += ring3[j + 1];
            }
            if( j + 2 < optInSMA3Period ) {
               t3 += ring3[j + 2];
            }
            for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring3_Idx ) {
               t0 += ring3[j];
               t1 += ring3[j + 1];
               t2 += ring3[j + 2];
               t3 += ring3[j + 3];
               j += 4;
            }
            if( j < ring3_Idx ) {
               t0 += ring3[j];
            }
            if( j + 1 < ring3_Idx ) {
               t1 += ring3[j + 1];
            }
            if( j + 2 < ring3_Idx ) {
               t2 += ring3[j + 2];
            }
            for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total3 = t0 + t1 + (t2 + t3);
            next3 += interval3;
         }
         if( inIdx <= endIdx && inIdx == next4 ) {
            t0 = ring4[ring4_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring4_Idx + 1;
            while( j + 3 < optInSMA4Period ) {
               t1 += ring4[j];
               t2 += ring4[j + 1];
               t3 += ring4[j + 2];
               t0 += ring4[j + 3];
               j += 4;
            }
            if( j < optInSMA4Period ) {
               t1 += ring4[j];
            }
            if( j + 1 < optInSMA4Period ) {
               t2 += ring4[j + 1];
            }
            if( j + 2 < optInSMA4Period ) {
               t3 += ring4[j + 2];
            }
            for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring4_Idx ) {
               t0 += ring4[j];
               t1 += ring4[j + 1];
               t2 += ring4[j + 2];
               t3 += ring4[j + 3];
               j += 4;
            }
            if( j < ring4_Idx ) {
               t0 += ring4[j];
            }
            if( j + 1 < ring4_Idx ) {
               t1 += ring4[j + 1];
            }
            if( j + 2 < ring4_Idx ) {
               t2 += ring4[j + 2];
            }
            for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total4 = t0 + t1 + (t2 + t3);
            next4 += interval4;
         }
      }
      sigRing[sigRing_Idx] = 0.0;
      outIdx = 0;
      if( optInSMA1Period == 1 || optInSMA2Period == 1 || optInSMA3Period == 1 || optInSMA4Period == 1 || optInSignalPeriod == 1 ) {
         while( inIdx <= endIdx ) {
            runEndIdx = endIdx;
            if( next1 <= runEndIdx ) {
               runEndIdx = next1 - 1;
            }
            if( next2 <= runEndIdx ) {
               runEndIdx = next2 - 1;
            }
            if( next3 <= runEndIdx ) {
               runEndIdx = next3 - 1;
            }
            if( next4 <= runEndIdx ) {
               runEndIdx = next4 - 1;
            }
            if( sigNext <= runEndIdx ) {
               runEndIdx = sigNext - 1;
            }
            while( inIdx <= runEndIdx ) {
               prior = inReal[den1];
               den1 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total1 += roc - ring1[ring1_Idx];
               rcma1 = (optInSMA1Period == 1) ? roc : total1 / (double)optInSMA1Period;
               ring1[ring1_Idx] = roc;
               ring1_Idx++;
               if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
               prior = inReal[den2];
               den2 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total2 += roc - ring2[ring2_Idx];
               rcma2 = (optInSMA2Period == 1) ? roc : total2 / (double)optInSMA2Period;
               ring2[ring2_Idx] = roc;
               ring2_Idx++;
               if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
               prior = inReal[den3];
               den3 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total3 += roc - ring3[ring3_Idx];
               rcma3 = (optInSMA3Period == 1) ? roc : total3 / (double)optInSMA3Period;
               ring3[ring3_Idx] = roc;
               ring3_Idx++;
               if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
               prior = inReal[den4];
               den4 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total4 += roc - ring4[ring4_Idx];
               rcma4 = (optInSMA4Period == 1) ? roc : total4 / (double)optInSMA4Period;
               ring4[ring4_Idx] = roc;
               ring4_Idx++;
               if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
               kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
               sigTotal += kst - sigRing[sigRing_Idx];
               sig = (optInSignalPeriod == 1) ? kst : sigTotal / (double)optInSignalPeriod;
               sigRing[sigRing_Idx] = kst;
               sigRing_Idx++;
               if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
               outKST[outIdx] = kst;
               outKSTSignal[outIdx] = sig;
               outIdx += 1;
               inIdx += 1;
            }
            if( inIdx <= endIdx && inIdx == next1 ) {
               t0 = ring1[ring1_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring1_Idx + 1;
               while( j + 3 < optInSMA1Period ) {
                  t1 += ring1[j];
                  t2 += ring1[j + 1];
                  t3 += ring1[j + 2];
                  t0 += ring1[j + 3];
                  j += 4;
               }
               if( j < optInSMA1Period ) {
                  t1 += ring1[j];
               }
               if( j + 1 < optInSMA1Period ) {
                  t2 += ring1[j + 1];
               }
               if( j + 2 < optInSMA1Period ) {
                  t3 += ring1[j + 2];
               }
               for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring1_Idx ) {
                  t0 += ring1[j];
                  t1 += ring1[j + 1];
                  t2 += ring1[j + 2];
                  t3 += ring1[j + 3];
                  j += 4;
               }
               if( j < ring1_Idx ) {
                  t0 += ring1[j];
               }
               if( j + 1 < ring1_Idx ) {
                  t1 += ring1[j + 1];
               }
               if( j + 2 < ring1_Idx ) {
                  t2 += ring1[j + 2];
               }
               for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total1 = t0 + t1 + (t2 + t3);
               next1 += interval1;
            }
            if( inIdx <= endIdx && inIdx == next2 ) {
               t0 = ring2[ring2_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring2_Idx + 1;
               while( j + 3 < optInSMA2Period ) {
                  t1 += ring2[j];
                  t2 += ring2[j + 1];
                  t3 += ring2[j + 2];
                  t0 += ring2[j + 3];
                  j += 4;
               }
               if( j < optInSMA2Period ) {
                  t1 += ring2[j];
               }
               if( j + 1 < optInSMA2Period ) {
                  t2 += ring2[j + 1];
               }
               if( j + 2 < optInSMA2Period ) {
                  t3 += ring2[j + 2];
               }
               for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring2_Idx ) {
                  t0 += ring2[j];
                  t1 += ring2[j + 1];
                  t2 += ring2[j + 2];
                  t3 += ring2[j + 3];
                  j += 4;
               }
               if( j < ring2_Idx ) {
                  t0 += ring2[j];
               }
               if( j + 1 < ring2_Idx ) {
                  t1 += ring2[j + 1];
               }
               if( j + 2 < ring2_Idx ) {
                  t2 += ring2[j + 2];
               }
               for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total2 = t0 + t1 + (t2 + t3);
               next2 += interval2;
            }
            if( inIdx <= endIdx && inIdx == next3 ) {
               t0 = ring3[ring3_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring3_Idx + 1;
               while( j + 3 < optInSMA3Period ) {
                  t1 += ring3[j];
                  t2 += ring3[j + 1];
                  t3 += ring3[j + 2];
                  t0 += ring3[j + 3];
                  j += 4;
               }
               if( j < optInSMA3Period ) {
                  t1 += ring3[j];
               }
               if( j + 1 < optInSMA3Period ) {
                  t2 += ring3[j + 1];
               }
               if( j + 2 < optInSMA3Period ) {
                  t3 += ring3[j + 2];
               }
               for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring3_Idx ) {
                  t0 += ring3[j];
                  t1 += ring3[j + 1];
                  t2 += ring3[j + 2];
                  t3 += ring3[j + 3];
                  j += 4;
               }
               if( j < ring3_Idx ) {
                  t0 += ring3[j];
               }
               if( j + 1 < ring3_Idx ) {
                  t1 += ring3[j + 1];
               }
               if( j + 2 < ring3_Idx ) {
                  t2 += ring3[j + 2];
               }
               for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total3 = t0 + t1 + (t2 + t3);
               next3 += interval3;
            }
            if( inIdx <= endIdx && inIdx == next4 ) {
               t0 = ring4[ring4_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring4_Idx + 1;
               while( j + 3 < optInSMA4Period ) {
                  t1 += ring4[j];
                  t2 += ring4[j + 1];
                  t3 += ring4[j + 2];
                  t0 += ring4[j + 3];
                  j += 4;
               }
               if( j < optInSMA4Period ) {
                  t1 += ring4[j];
               }
               if( j + 1 < optInSMA4Period ) {
                  t2 += ring4[j + 1];
               }
               if( j + 2 < optInSMA4Period ) {
                  t3 += ring4[j + 2];
               }
               for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring4_Idx ) {
                  t0 += ring4[j];
                  t1 += ring4[j + 1];
                  t2 += ring4[j + 2];
                  t3 += ring4[j + 3];
                  j += 4;
               }
               if( j < ring4_Idx ) {
                  t0 += ring4[j];
               }
               if( j + 1 < ring4_Idx ) {
                  t1 += ring4[j + 1];
               }
               if( j + 2 < ring4_Idx ) {
                  t2 += ring4[j + 2];
               }
               for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total4 = t0 + t1 + (t2 + t3);
               next4 += interval4;
            }
            if( inIdx <= endIdx && inIdx == sigNext ) {
               t0 = sigRing[sigRing_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = sigRing_Idx + 1;
               while( j + 3 < optInSignalPeriod ) {
                  t1 += sigRing[j];
                  t2 += sigRing[j + 1];
                  t3 += sigRing[j + 2];
                  t0 += sigRing[j + 3];
                  j += 4;
               }
               if( j < optInSignalPeriod ) {
                  t1 += sigRing[j];
               }
               if( j + 1 < optInSignalPeriod ) {
                  t2 += sigRing[j + 1];
               }
               if( j + 2 < optInSignalPeriod ) {
                  t3 += sigRing[j + 2];
               }
               for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < sigRing_Idx ) {
                  t0 += sigRing[j];
                  t1 += sigRing[j + 1];
                  t2 += sigRing[j + 2];
                  t3 += sigRing[j + 3];
                  j += 4;
               }
               if( j < sigRing_Idx ) {
                  t0 += sigRing[j];
               }
               if( j + 1 < sigRing_Idx ) {
                  t1 += sigRing[j + 1];
               }
               if( j + 2 < sigRing_Idx ) {
                  t2 += sigRing[j + 2];
               }
               for( j = sigRing_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               sigTotal = t0 + t1 + (t2 + t3);
               sigNext += sigInterval;
            }
         }
      } else {
         while( inIdx <= endIdx ) {
            runEndIdx = endIdx;
            if( next1 <= runEndIdx ) {
               runEndIdx = next1 - 1;
            }
            if( next2 <= runEndIdx ) {
               runEndIdx = next2 - 1;
            }
            if( next3 <= runEndIdx ) {
               runEndIdx = next3 - 1;
            }
            if( next4 <= runEndIdx ) {
               runEndIdx = next4 - 1;
            }
            if( sigNext <= runEndIdx ) {
               runEndIdx = sigNext - 1;
            }
            while( inIdx <= runEndIdx ) {
               prior = inReal[den1];
               den1 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total1 += roc - ring1[ring1_Idx];
               rcma1 = total1 / (double)optInSMA1Period;
               ring1[ring1_Idx] = roc;
               ring1_Idx++;
               if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
               prior = inReal[den2];
               den2 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total2 += roc - ring2[ring2_Idx];
               rcma2 = total2 / (double)optInSMA2Period;
               ring2[ring2_Idx] = roc;
               ring2_Idx++;
               if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
               prior = inReal[den3];
               den3 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total3 += roc - ring3[ring3_Idx];
               rcma3 = total3 / (double)optInSMA3Period;
               ring3[ring3_Idx] = roc;
               ring3_Idx++;
               if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
               prior = inReal[den4];
               den4 += 1;
               roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total4 += roc - ring4[ring4_Idx];
               rcma4 = total4 / (double)optInSMA4Period;
               ring4[ring4_Idx] = roc;
               ring4_Idx++;
               if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
               kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
               sigTotal += kst - sigRing[sigRing_Idx];
               sig = sigTotal / (double)optInSignalPeriod;
               sigRing[sigRing_Idx] = kst;
               sigRing_Idx++;
               if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
               outKST[outIdx] = kst;
               outKSTSignal[outIdx] = sig;
               outIdx += 1;
               inIdx += 1;
            }
            if( inIdx <= endIdx && inIdx == next1 ) {
               t0 = ring1[ring1_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring1_Idx + 1;
               while( j + 3 < optInSMA1Period ) {
                  t1 += ring1[j];
                  t2 += ring1[j + 1];
                  t3 += ring1[j + 2];
                  t0 += ring1[j + 3];
                  j += 4;
               }
               if( j < optInSMA1Period ) {
                  t1 += ring1[j];
               }
               if( j + 1 < optInSMA1Period ) {
                  t2 += ring1[j + 1];
               }
               if( j + 2 < optInSMA1Period ) {
                  t3 += ring1[j + 2];
               }
               for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring1_Idx ) {
                  t0 += ring1[j];
                  t1 += ring1[j + 1];
                  t2 += ring1[j + 2];
                  t3 += ring1[j + 3];
                  j += 4;
               }
               if( j < ring1_Idx ) {
                  t0 += ring1[j];
               }
               if( j + 1 < ring1_Idx ) {
                  t1 += ring1[j + 1];
               }
               if( j + 2 < ring1_Idx ) {
                  t2 += ring1[j + 2];
               }
               for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total1 = t0 + t1 + (t2 + t3);
               next1 += interval1;
            }
            if( inIdx <= endIdx && inIdx == next2 ) {
               t0 = ring2[ring2_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring2_Idx + 1;
               while( j + 3 < optInSMA2Period ) {
                  t1 += ring2[j];
                  t2 += ring2[j + 1];
                  t3 += ring2[j + 2];
                  t0 += ring2[j + 3];
                  j += 4;
               }
               if( j < optInSMA2Period ) {
                  t1 += ring2[j];
               }
               if( j + 1 < optInSMA2Period ) {
                  t2 += ring2[j + 1];
               }
               if( j + 2 < optInSMA2Period ) {
                  t3 += ring2[j + 2];
               }
               for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring2_Idx ) {
                  t0 += ring2[j];
                  t1 += ring2[j + 1];
                  t2 += ring2[j + 2];
                  t3 += ring2[j + 3];
                  j += 4;
               }
               if( j < ring2_Idx ) {
                  t0 += ring2[j];
               }
               if( j + 1 < ring2_Idx ) {
                  t1 += ring2[j + 1];
               }
               if( j + 2 < ring2_Idx ) {
                  t2 += ring2[j + 2];
               }
               for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total2 = t0 + t1 + (t2 + t3);
               next2 += interval2;
            }
            if( inIdx <= endIdx && inIdx == next3 ) {
               t0 = ring3[ring3_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring3_Idx + 1;
               while( j + 3 < optInSMA3Period ) {
                  t1 += ring3[j];
                  t2 += ring3[j + 1];
                  t3 += ring3[j + 2];
                  t0 += ring3[j + 3];
                  j += 4;
               }
               if( j < optInSMA3Period ) {
                  t1 += ring3[j];
               }
               if( j + 1 < optInSMA3Period ) {
                  t2 += ring3[j + 1];
               }
               if( j + 2 < optInSMA3Period ) {
                  t3 += ring3[j + 2];
               }
               for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring3_Idx ) {
                  t0 += ring3[j];
                  t1 += ring3[j + 1];
                  t2 += ring3[j + 2];
                  t3 += ring3[j + 3];
                  j += 4;
               }
               if( j < ring3_Idx ) {
                  t0 += ring3[j];
               }
               if( j + 1 < ring3_Idx ) {
                  t1 += ring3[j + 1];
               }
               if( j + 2 < ring3_Idx ) {
                  t2 += ring3[j + 2];
               }
               for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total3 = t0 + t1 + (t2 + t3);
               next3 += interval3;
            }
            if( inIdx <= endIdx && inIdx == next4 ) {
               t0 = ring4[ring4_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring4_Idx + 1;
               while( j + 3 < optInSMA4Period ) {
                  t1 += ring4[j];
                  t2 += ring4[j + 1];
                  t3 += ring4[j + 2];
                  t0 += ring4[j + 3];
                  j += 4;
               }
               if( j < optInSMA4Period ) {
                  t1 += ring4[j];
               }
               if( j + 1 < optInSMA4Period ) {
                  t2 += ring4[j + 1];
               }
               if( j + 2 < optInSMA4Period ) {
                  t3 += ring4[j + 2];
               }
               for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring4_Idx ) {
                  t0 += ring4[j];
                  t1 += ring4[j + 1];
                  t2 += ring4[j + 2];
                  t3 += ring4[j + 3];
                  j += 4;
               }
               if( j < ring4_Idx ) {
                  t0 += ring4[j];
               }
               if( j + 1 < ring4_Idx ) {
                  t1 += ring4[j + 1];
               }
               if( j + 2 < ring4_Idx ) {
                  t2 += ring4[j + 2];
               }
               for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total4 = t0 + t1 + (t2 + t3);
               next4 += interval4;
            }
            if( inIdx <= endIdx && inIdx == sigNext ) {
               t0 = sigRing[sigRing_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = sigRing_Idx + 1;
               while( j + 3 < optInSignalPeriod ) {
                  t1 += sigRing[j];
                  t2 += sigRing[j + 1];
                  t3 += sigRing[j + 2];
                  t0 += sigRing[j + 3];
                  j += 4;
               }
               if( j < optInSignalPeriod ) {
                  t1 += sigRing[j];
               }
               if( j + 1 < optInSignalPeriod ) {
                  t2 += sigRing[j + 1];
               }
               if( j + 2 < optInSignalPeriod ) {
                  t3 += sigRing[j + 2];
               }
               for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < sigRing_Idx ) {
                  t0 += sigRing[j];
                  t1 += sigRing[j + 1];
                  t2 += sigRing[j + 2];
                  t3 += sigRing[j + 3];
                  j += 4;
               }
               if( j < sigRing_Idx ) {
                  t0 += sigRing[j];
               }
               if( j + 1 < sigRing_Idx ) {
                  t1 += sigRing[j + 1];
               }
               if( j + 2 < sigRing_Idx ) {
                  t2 += sigRing[j + 2];
               }
               for( j = sigRing_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               sigTotal = t0 + t1 + (t2 + t3);
               sigNext += sigInterval;
            }
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode kstImpl( int startIdx,
                    int endIdx,
                    float inReal[],
                    int optInROC1Period,
                    int optInROC2Period,
                    int optInROC3Period,
                    int optInROC4Period,
                    int optInSMA1Period,
                    int optInSMA2Period,
                    int optInSMA3Period,
                    int optInSMA4Period,
                    int optInSignalPeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outKST[],
                    double outKSTSignal[] )
   {
      int outIdx;
      int inIdx;
      int lookbackTotal;
      int sigStart;
      int den1;
      int den2;
      int den3;
      int den4;
      double prior;
      double roc;
      double kst;
      double sig;
      double total1;
      double total2;
      double total3;
      double total4;
      double sigTotal;
      double rcma1;
      double rcma2;
      double rcma3;
      double rcma4;
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      int runEndIdx;
      int interval1;
      int interval2;
      int interval3;
      int interval4;
      int sigInterval;
      int next1;
      int next2;
      int next3;
      int next4;
      int sigNext;
      double[] ring1;
      int ring1_Idx = 0;
      int maxIdx_ring1;
      double[] ring2;
      int ring2_Idx = 0;
      int maxIdx_ring2;
      double[] ring3;
      int ring3_Idx = 0;
      int maxIdx_ring3;
      double[] ring4;
      int ring4_Idx = 0;
      int maxIdx_ring4;
      double[] sigRing;
      int sigRing_Idx = 0;
      int maxIdx_sigRing;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInROC1Period == Integer.MIN_VALUE ) {
         optInROC1Period = 10;
      } else if( optInROC1Period < 1 || optInROC1Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC2Period == Integer.MIN_VALUE ) {
         optInROC2Period = 15;
      } else if( optInROC2Period < 1 || optInROC2Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC3Period == Integer.MIN_VALUE ) {
         optInROC3Period = 20;
      } else if( optInROC3Period < 1 || optInROC3Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC4Period == Integer.MIN_VALUE ) {
         optInROC4Period = 30;
      } else if( optInROC4Period < 1 || optInROC4Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA1Period == Integer.MIN_VALUE ) {
         optInSMA1Period = 10;
      } else if( optInSMA1Period < 1 || optInSMA1Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA2Period == Integer.MIN_VALUE ) {
         optInSMA2Period = 10;
      } else if( optInSMA2Period < 1 || optInSMA2Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA3Period == Integer.MIN_VALUE ) {
         optInSMA3Period = 10;
      } else if( optInSMA3Period < 1 || optInSMA3Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA4Period == Integer.MIN_VALUE ) {
         optInSMA4Period = 15;
      } else if( optInSMA4Period < 1 || optInSMA4Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSignalPeriod == Integer.MIN_VALUE ) {
         optInSignalPeriod = 9;
      } else if( optInSignalPeriod < 1 || optInSignalPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outKST == outKSTSignal ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInSMA1Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring1 = new double[optInSMA1Period];
      maxIdx_ring1 = (optInSMA1Period)-1;
      ring1_Idx = 0;
      if( optInSMA2Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring2 = new double[optInSMA2Period];
      maxIdx_ring2 = (optInSMA2Period)-1;
      ring2_Idx = 0;
      if( optInSMA3Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring3 = new double[optInSMA3Period];
      maxIdx_ring3 = (optInSMA3Period)-1;
      ring3_Idx = 0;
      if( optInSMA4Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring4 = new double[optInSMA4Period];
      maxIdx_ring4 = (optInSMA4Period)-1;
      ring4_Idx = 0;
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sigRing = new double[optInSignalPeriod];
      maxIdx_sigRing = (optInSignalPeriod)-1;
      sigRing_Idx = 0;
      sigStart = startIdx - (optInSignalPeriod - 1);
      sigTotal = 0.0;
      total4 = sigTotal;
      total3 = total4;
      total2 = total3;
      total1 = total2;
      inIdx = sigStart - (optInSMA1Period - 1);
      den1 = inIdx - optInROC1Period;
      while( inIdx < sigStart ) {
         prior = (double)inReal[den1];
         den1 += 1;
         roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total1 += roc;
         ring1[ring1_Idx] = roc;
         ring1_Idx++;
         if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
         inIdx += 1;
      }
      ring1[ring1_Idx] = 0.0;
      inIdx = sigStart - (optInSMA2Period - 1);
      den2 = inIdx - optInROC2Period;
      while( inIdx < sigStart ) {
         prior = (double)inReal[den2];
         den2 += 1;
         roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total2 += roc;
         ring2[ring2_Idx] = roc;
         ring2_Idx++;
         if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
         inIdx += 1;
      }
      ring2[ring2_Idx] = 0.0;
      inIdx = sigStart - (optInSMA3Period - 1);
      den3 = inIdx - optInROC3Period;
      while( inIdx < sigStart ) {
         prior = (double)inReal[den3];
         den3 += 1;
         roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total3 += roc;
         ring3[ring3_Idx] = roc;
         ring3_Idx++;
         if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
         inIdx += 1;
      }
      ring3[ring3_Idx] = 0.0;
      inIdx = sigStart - (optInSMA4Period - 1);
      den4 = inIdx - optInROC4Period;
      while( inIdx < sigStart ) {
         prior = (double)inReal[den4];
         den4 += 1;
         roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total4 += roc;
         ring4[ring4_Idx] = roc;
         ring4_Idx++;
         if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
         inIdx += 1;
      }
      ring4[ring4_Idx] = 0.0;
      interval1 = 4096;
      while( interval1 < 32 * optInSMA1Period ) {
         interval1 <<= 1;
      }
      interval2 = 4096;
      while( interval2 < 32 * optInSMA2Period ) {
         interval2 <<= 1;
      }
      interval3 = 4096;
      while( interval3 < 32 * optInSMA3Period ) {
         interval3 <<= 1;
      }
      interval4 = 4096;
      while( interval4 < 32 * optInSMA4Period ) {
         interval4 <<= 1;
      }
      sigInterval = 4096;
      while( sigInterval < 32 * optInSignalPeriod ) {
         sigInterval <<= 1;
      }
      next1 = sigStart + interval1;
      next2 = sigStart + interval2;
      next3 = sigStart + interval3;
      next4 = sigStart + interval4;
      sigNext = startIdx + sigInterval;
      inIdx = sigStart;
      while( inIdx < startIdx ) {
         runEndIdx = startIdx - 1;
         if( next1 <= runEndIdx ) {
            runEndIdx = next1 - 1;
         }
         if( next2 <= runEndIdx ) {
            runEndIdx = next2 - 1;
         }
         if( next3 <= runEndIdx ) {
            runEndIdx = next3 - 1;
         }
         if( next4 <= runEndIdx ) {
            runEndIdx = next4 - 1;
         }
         while( inIdx <= runEndIdx ) {
            prior = (double)inReal[den1];
            den1 += 1;
            roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total1 += roc - ring1[ring1_Idx];
            rcma1 = (optInSMA1Period == 1) ? roc : total1 / (double)optInSMA1Period;
            ring1[ring1_Idx] = roc;
            ring1_Idx++;
            if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
            prior = (double)inReal[den2];
            den2 += 1;
            roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total2 += roc - ring2[ring2_Idx];
            rcma2 = (optInSMA2Period == 1) ? roc : total2 / (double)optInSMA2Period;
            ring2[ring2_Idx] = roc;
            ring2_Idx++;
            if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
            prior = (double)inReal[den3];
            den3 += 1;
            roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total3 += roc - ring3[ring3_Idx];
            rcma3 = (optInSMA3Period == 1) ? roc : total3 / (double)optInSMA3Period;
            ring3[ring3_Idx] = roc;
            ring3_Idx++;
            if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
            prior = (double)inReal[den4];
            den4 += 1;
            roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
            total4 += roc - ring4[ring4_Idx];
            rcma4 = (optInSMA4Period == 1) ? roc : total4 / (double)optInSMA4Period;
            ring4[ring4_Idx] = roc;
            ring4_Idx++;
            if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
            kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
            sigTotal += kst;
            sigRing[sigRing_Idx] = kst;
            sigRing_Idx++;
            if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
            inIdx += 1;
         }
         if( inIdx <= endIdx && inIdx == next1 ) {
            t0 = ring1[ring1_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring1_Idx + 1;
            while( j + 3 < optInSMA1Period ) {
               t1 += ring1[j];
               t2 += ring1[j + 1];
               t3 += ring1[j + 2];
               t0 += ring1[j + 3];
               j += 4;
            }
            if( j < optInSMA1Period ) {
               t1 += ring1[j];
            }
            if( j + 1 < optInSMA1Period ) {
               t2 += ring1[j + 1];
            }
            if( j + 2 < optInSMA1Period ) {
               t3 += ring1[j + 2];
            }
            for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring1_Idx ) {
               t0 += ring1[j];
               t1 += ring1[j + 1];
               t2 += ring1[j + 2];
               t3 += ring1[j + 3];
               j += 4;
            }
            if( j < ring1_Idx ) {
               t0 += ring1[j];
            }
            if( j + 1 < ring1_Idx ) {
               t1 += ring1[j + 1];
            }
            if( j + 2 < ring1_Idx ) {
               t2 += ring1[j + 2];
            }
            for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total1 = t0 + t1 + (t2 + t3);
            next1 += interval1;
         }
         if( inIdx <= endIdx && inIdx == next2 ) {
            t0 = ring2[ring2_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring2_Idx + 1;
            while( j + 3 < optInSMA2Period ) {
               t1 += ring2[j];
               t2 += ring2[j + 1];
               t3 += ring2[j + 2];
               t0 += ring2[j + 3];
               j += 4;
            }
            if( j < optInSMA2Period ) {
               t1 += ring2[j];
            }
            if( j + 1 < optInSMA2Period ) {
               t2 += ring2[j + 1];
            }
            if( j + 2 < optInSMA2Period ) {
               t3 += ring2[j + 2];
            }
            for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring2_Idx ) {
               t0 += ring2[j];
               t1 += ring2[j + 1];
               t2 += ring2[j + 2];
               t3 += ring2[j + 3];
               j += 4;
            }
            if( j < ring2_Idx ) {
               t0 += ring2[j];
            }
            if( j + 1 < ring2_Idx ) {
               t1 += ring2[j + 1];
            }
            if( j + 2 < ring2_Idx ) {
               t2 += ring2[j + 2];
            }
            for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total2 = t0 + t1 + (t2 + t3);
            next2 += interval2;
         }
         if( inIdx <= endIdx && inIdx == next3 ) {
            t0 = ring3[ring3_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring3_Idx + 1;
            while( j + 3 < optInSMA3Period ) {
               t1 += ring3[j];
               t2 += ring3[j + 1];
               t3 += ring3[j + 2];
               t0 += ring3[j + 3];
               j += 4;
            }
            if( j < optInSMA3Period ) {
               t1 += ring3[j];
            }
            if( j + 1 < optInSMA3Period ) {
               t2 += ring3[j + 1];
            }
            if( j + 2 < optInSMA3Period ) {
               t3 += ring3[j + 2];
            }
            for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring3_Idx ) {
               t0 += ring3[j];
               t1 += ring3[j + 1];
               t2 += ring3[j + 2];
               t3 += ring3[j + 3];
               j += 4;
            }
            if( j < ring3_Idx ) {
               t0 += ring3[j];
            }
            if( j + 1 < ring3_Idx ) {
               t1 += ring3[j + 1];
            }
            if( j + 2 < ring3_Idx ) {
               t2 += ring3[j + 2];
            }
            for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total3 = t0 + t1 + (t2 + t3);
            next3 += interval3;
         }
         if( inIdx <= endIdx && inIdx == next4 ) {
            t0 = ring4[ring4_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring4_Idx + 1;
            while( j + 3 < optInSMA4Period ) {
               t1 += ring4[j];
               t2 += ring4[j + 1];
               t3 += ring4[j + 2];
               t0 += ring4[j + 3];
               j += 4;
            }
            if( j < optInSMA4Period ) {
               t1 += ring4[j];
            }
            if( j + 1 < optInSMA4Period ) {
               t2 += ring4[j + 1];
            }
            if( j + 2 < optInSMA4Period ) {
               t3 += ring4[j + 2];
            }
            for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring4_Idx ) {
               t0 += ring4[j];
               t1 += ring4[j + 1];
               t2 += ring4[j + 2];
               t3 += ring4[j + 3];
               j += 4;
            }
            if( j < ring4_Idx ) {
               t0 += ring4[j];
            }
            if( j + 1 < ring4_Idx ) {
               t1 += ring4[j + 1];
            }
            if( j + 2 < ring4_Idx ) {
               t2 += ring4[j + 2];
            }
            for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total4 = t0 + t1 + (t2 + t3);
            next4 += interval4;
         }
      }
      sigRing[sigRing_Idx] = 0.0;
      outIdx = 0;
      if( optInSMA1Period == 1 || optInSMA2Period == 1 || optInSMA3Period == 1 || optInSMA4Period == 1 || optInSignalPeriod == 1 ) {
         while( inIdx <= endIdx ) {
            runEndIdx = endIdx;
            if( next1 <= runEndIdx ) {
               runEndIdx = next1 - 1;
            }
            if( next2 <= runEndIdx ) {
               runEndIdx = next2 - 1;
            }
            if( next3 <= runEndIdx ) {
               runEndIdx = next3 - 1;
            }
            if( next4 <= runEndIdx ) {
               runEndIdx = next4 - 1;
            }
            if( sigNext <= runEndIdx ) {
               runEndIdx = sigNext - 1;
            }
            while( inIdx <= runEndIdx ) {
               prior = (double)inReal[den1];
               den1 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total1 += roc - ring1[ring1_Idx];
               rcma1 = (optInSMA1Period == 1) ? roc : total1 / (double)optInSMA1Period;
               ring1[ring1_Idx] = roc;
               ring1_Idx++;
               if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
               prior = (double)inReal[den2];
               den2 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total2 += roc - ring2[ring2_Idx];
               rcma2 = (optInSMA2Period == 1) ? roc : total2 / (double)optInSMA2Period;
               ring2[ring2_Idx] = roc;
               ring2_Idx++;
               if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
               prior = (double)inReal[den3];
               den3 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total3 += roc - ring3[ring3_Idx];
               rcma3 = (optInSMA3Period == 1) ? roc : total3 / (double)optInSMA3Period;
               ring3[ring3_Idx] = roc;
               ring3_Idx++;
               if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
               prior = (double)inReal[den4];
               den4 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total4 += roc - ring4[ring4_Idx];
               rcma4 = (optInSMA4Period == 1) ? roc : total4 / (double)optInSMA4Period;
               ring4[ring4_Idx] = roc;
               ring4_Idx++;
               if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
               kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
               sigTotal += kst - sigRing[sigRing_Idx];
               sig = (optInSignalPeriod == 1) ? kst : sigTotal / (double)optInSignalPeriod;
               sigRing[sigRing_Idx] = kst;
               sigRing_Idx++;
               if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
               outKST[outIdx] = kst;
               outKSTSignal[outIdx] = sig;
               outIdx += 1;
               inIdx += 1;
            }
            if( inIdx <= endIdx && inIdx == next1 ) {
               t0 = ring1[ring1_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring1_Idx + 1;
               while( j + 3 < optInSMA1Period ) {
                  t1 += ring1[j];
                  t2 += ring1[j + 1];
                  t3 += ring1[j + 2];
                  t0 += ring1[j + 3];
                  j += 4;
               }
               if( j < optInSMA1Period ) {
                  t1 += ring1[j];
               }
               if( j + 1 < optInSMA1Period ) {
                  t2 += ring1[j + 1];
               }
               if( j + 2 < optInSMA1Period ) {
                  t3 += ring1[j + 2];
               }
               for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring1_Idx ) {
                  t0 += ring1[j];
                  t1 += ring1[j + 1];
                  t2 += ring1[j + 2];
                  t3 += ring1[j + 3];
                  j += 4;
               }
               if( j < ring1_Idx ) {
                  t0 += ring1[j];
               }
               if( j + 1 < ring1_Idx ) {
                  t1 += ring1[j + 1];
               }
               if( j + 2 < ring1_Idx ) {
                  t2 += ring1[j + 2];
               }
               for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total1 = t0 + t1 + (t2 + t3);
               next1 += interval1;
            }
            if( inIdx <= endIdx && inIdx == next2 ) {
               t0 = ring2[ring2_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring2_Idx + 1;
               while( j + 3 < optInSMA2Period ) {
                  t1 += ring2[j];
                  t2 += ring2[j + 1];
                  t3 += ring2[j + 2];
                  t0 += ring2[j + 3];
                  j += 4;
               }
               if( j < optInSMA2Period ) {
                  t1 += ring2[j];
               }
               if( j + 1 < optInSMA2Period ) {
                  t2 += ring2[j + 1];
               }
               if( j + 2 < optInSMA2Period ) {
                  t3 += ring2[j + 2];
               }
               for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring2_Idx ) {
                  t0 += ring2[j];
                  t1 += ring2[j + 1];
                  t2 += ring2[j + 2];
                  t3 += ring2[j + 3];
                  j += 4;
               }
               if( j < ring2_Idx ) {
                  t0 += ring2[j];
               }
               if( j + 1 < ring2_Idx ) {
                  t1 += ring2[j + 1];
               }
               if( j + 2 < ring2_Idx ) {
                  t2 += ring2[j + 2];
               }
               for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total2 = t0 + t1 + (t2 + t3);
               next2 += interval2;
            }
            if( inIdx <= endIdx && inIdx == next3 ) {
               t0 = ring3[ring3_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring3_Idx + 1;
               while( j + 3 < optInSMA3Period ) {
                  t1 += ring3[j];
                  t2 += ring3[j + 1];
                  t3 += ring3[j + 2];
                  t0 += ring3[j + 3];
                  j += 4;
               }
               if( j < optInSMA3Period ) {
                  t1 += ring3[j];
               }
               if( j + 1 < optInSMA3Period ) {
                  t2 += ring3[j + 1];
               }
               if( j + 2 < optInSMA3Period ) {
                  t3 += ring3[j + 2];
               }
               for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring3_Idx ) {
                  t0 += ring3[j];
                  t1 += ring3[j + 1];
                  t2 += ring3[j + 2];
                  t3 += ring3[j + 3];
                  j += 4;
               }
               if( j < ring3_Idx ) {
                  t0 += ring3[j];
               }
               if( j + 1 < ring3_Idx ) {
                  t1 += ring3[j + 1];
               }
               if( j + 2 < ring3_Idx ) {
                  t2 += ring3[j + 2];
               }
               for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total3 = t0 + t1 + (t2 + t3);
               next3 += interval3;
            }
            if( inIdx <= endIdx && inIdx == next4 ) {
               t0 = ring4[ring4_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring4_Idx + 1;
               while( j + 3 < optInSMA4Period ) {
                  t1 += ring4[j];
                  t2 += ring4[j + 1];
                  t3 += ring4[j + 2];
                  t0 += ring4[j + 3];
                  j += 4;
               }
               if( j < optInSMA4Period ) {
                  t1 += ring4[j];
               }
               if( j + 1 < optInSMA4Period ) {
                  t2 += ring4[j + 1];
               }
               if( j + 2 < optInSMA4Period ) {
                  t3 += ring4[j + 2];
               }
               for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring4_Idx ) {
                  t0 += ring4[j];
                  t1 += ring4[j + 1];
                  t2 += ring4[j + 2];
                  t3 += ring4[j + 3];
                  j += 4;
               }
               if( j < ring4_Idx ) {
                  t0 += ring4[j];
               }
               if( j + 1 < ring4_Idx ) {
                  t1 += ring4[j + 1];
               }
               if( j + 2 < ring4_Idx ) {
                  t2 += ring4[j + 2];
               }
               for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total4 = t0 + t1 + (t2 + t3);
               next4 += interval4;
            }
            if( inIdx <= endIdx && inIdx == sigNext ) {
               t0 = sigRing[sigRing_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = sigRing_Idx + 1;
               while( j + 3 < optInSignalPeriod ) {
                  t1 += sigRing[j];
                  t2 += sigRing[j + 1];
                  t3 += sigRing[j + 2];
                  t0 += sigRing[j + 3];
                  j += 4;
               }
               if( j < optInSignalPeriod ) {
                  t1 += sigRing[j];
               }
               if( j + 1 < optInSignalPeriod ) {
                  t2 += sigRing[j + 1];
               }
               if( j + 2 < optInSignalPeriod ) {
                  t3 += sigRing[j + 2];
               }
               for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < sigRing_Idx ) {
                  t0 += sigRing[j];
                  t1 += sigRing[j + 1];
                  t2 += sigRing[j + 2];
                  t3 += sigRing[j + 3];
                  j += 4;
               }
               if( j < sigRing_Idx ) {
                  t0 += sigRing[j];
               }
               if( j + 1 < sigRing_Idx ) {
                  t1 += sigRing[j + 1];
               }
               if( j + 2 < sigRing_Idx ) {
                  t2 += sigRing[j + 2];
               }
               for( j = sigRing_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               sigTotal = t0 + t1 + (t2 + t3);
               sigNext += sigInterval;
            }
         }
      } else {
         while( inIdx <= endIdx ) {
            runEndIdx = endIdx;
            if( next1 <= runEndIdx ) {
               runEndIdx = next1 - 1;
            }
            if( next2 <= runEndIdx ) {
               runEndIdx = next2 - 1;
            }
            if( next3 <= runEndIdx ) {
               runEndIdx = next3 - 1;
            }
            if( next4 <= runEndIdx ) {
               runEndIdx = next4 - 1;
            }
            if( sigNext <= runEndIdx ) {
               runEndIdx = sigNext - 1;
            }
            while( inIdx <= runEndIdx ) {
               prior = (double)inReal[den1];
               den1 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total1 += roc - ring1[ring1_Idx];
               rcma1 = total1 / (double)optInSMA1Period;
               ring1[ring1_Idx] = roc;
               ring1_Idx++;
               if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
               prior = (double)inReal[den2];
               den2 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total2 += roc - ring2[ring2_Idx];
               rcma2 = total2 / (double)optInSMA2Period;
               ring2[ring2_Idx] = roc;
               ring2_Idx++;
               if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
               prior = (double)inReal[den3];
               den3 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total3 += roc - ring3[ring3_Idx];
               rcma3 = total3 / (double)optInSMA3Period;
               ring3[ring3_Idx] = roc;
               ring3_Idx++;
               if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
               prior = (double)inReal[den4];
               den4 += 1;
               roc = (prior != 0.0) ? ((double)inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
               total4 += roc - ring4[ring4_Idx];
               rcma4 = total4 / (double)optInSMA4Period;
               ring4[ring4_Idx] = roc;
               ring4_Idx++;
               if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
               kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
               sigTotal += kst - sigRing[sigRing_Idx];
               sig = sigTotal / (double)optInSignalPeriod;
               sigRing[sigRing_Idx] = kst;
               sigRing_Idx++;
               if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
               outKST[outIdx] = kst;
               outKSTSignal[outIdx] = sig;
               outIdx += 1;
               inIdx += 1;
            }
            if( inIdx <= endIdx && inIdx == next1 ) {
               t0 = ring1[ring1_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring1_Idx + 1;
               while( j + 3 < optInSMA1Period ) {
                  t1 += ring1[j];
                  t2 += ring1[j + 1];
                  t3 += ring1[j + 2];
                  t0 += ring1[j + 3];
                  j += 4;
               }
               if( j < optInSMA1Period ) {
                  t1 += ring1[j];
               }
               if( j + 1 < optInSMA1Period ) {
                  t2 += ring1[j + 1];
               }
               if( j + 2 < optInSMA1Period ) {
                  t3 += ring1[j + 2];
               }
               for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring1_Idx ) {
                  t0 += ring1[j];
                  t1 += ring1[j + 1];
                  t2 += ring1[j + 2];
                  t3 += ring1[j + 3];
                  j += 4;
               }
               if( j < ring1_Idx ) {
                  t0 += ring1[j];
               }
               if( j + 1 < ring1_Idx ) {
                  t1 += ring1[j + 1];
               }
               if( j + 2 < ring1_Idx ) {
                  t2 += ring1[j + 2];
               }
               for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total1 = t0 + t1 + (t2 + t3);
               next1 += interval1;
            }
            if( inIdx <= endIdx && inIdx == next2 ) {
               t0 = ring2[ring2_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring2_Idx + 1;
               while( j + 3 < optInSMA2Period ) {
                  t1 += ring2[j];
                  t2 += ring2[j + 1];
                  t3 += ring2[j + 2];
                  t0 += ring2[j + 3];
                  j += 4;
               }
               if( j < optInSMA2Period ) {
                  t1 += ring2[j];
               }
               if( j + 1 < optInSMA2Period ) {
                  t2 += ring2[j + 1];
               }
               if( j + 2 < optInSMA2Period ) {
                  t3 += ring2[j + 2];
               }
               for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring2_Idx ) {
                  t0 += ring2[j];
                  t1 += ring2[j + 1];
                  t2 += ring2[j + 2];
                  t3 += ring2[j + 3];
                  j += 4;
               }
               if( j < ring2_Idx ) {
                  t0 += ring2[j];
               }
               if( j + 1 < ring2_Idx ) {
                  t1 += ring2[j + 1];
               }
               if( j + 2 < ring2_Idx ) {
                  t2 += ring2[j + 2];
               }
               for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total2 = t0 + t1 + (t2 + t3);
               next2 += interval2;
            }
            if( inIdx <= endIdx && inIdx == next3 ) {
               t0 = ring3[ring3_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring3_Idx + 1;
               while( j + 3 < optInSMA3Period ) {
                  t1 += ring3[j];
                  t2 += ring3[j + 1];
                  t3 += ring3[j + 2];
                  t0 += ring3[j + 3];
                  j += 4;
               }
               if( j < optInSMA3Period ) {
                  t1 += ring3[j];
               }
               if( j + 1 < optInSMA3Period ) {
                  t2 += ring3[j + 1];
               }
               if( j + 2 < optInSMA3Period ) {
                  t3 += ring3[j + 2];
               }
               for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring3_Idx ) {
                  t0 += ring3[j];
                  t1 += ring3[j + 1];
                  t2 += ring3[j + 2];
                  t3 += ring3[j + 3];
                  j += 4;
               }
               if( j < ring3_Idx ) {
                  t0 += ring3[j];
               }
               if( j + 1 < ring3_Idx ) {
                  t1 += ring3[j + 1];
               }
               if( j + 2 < ring3_Idx ) {
                  t2 += ring3[j + 2];
               }
               for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total3 = t0 + t1 + (t2 + t3);
               next3 += interval3;
            }
            if( inIdx <= endIdx && inIdx == next4 ) {
               t0 = ring4[ring4_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = ring4_Idx + 1;
               while( j + 3 < optInSMA4Period ) {
                  t1 += ring4[j];
                  t2 += ring4[j + 1];
                  t3 += ring4[j + 2];
                  t0 += ring4[j + 3];
                  j += 4;
               }
               if( j < optInSMA4Period ) {
                  t1 += ring4[j];
               }
               if( j + 1 < optInSMA4Period ) {
                  t2 += ring4[j + 1];
               }
               if( j + 2 < optInSMA4Period ) {
                  t3 += ring4[j + 2];
               }
               for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < ring4_Idx ) {
                  t0 += ring4[j];
                  t1 += ring4[j + 1];
                  t2 += ring4[j + 2];
                  t3 += ring4[j + 3];
                  j += 4;
               }
               if( j < ring4_Idx ) {
                  t0 += ring4[j];
               }
               if( j + 1 < ring4_Idx ) {
                  t1 += ring4[j + 1];
               }
               if( j + 2 < ring4_Idx ) {
                  t2 += ring4[j + 2];
               }
               for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               total4 = t0 + t1 + (t2 + t3);
               next4 += interval4;
            }
            if( inIdx <= endIdx && inIdx == sigNext ) {
               t0 = sigRing[sigRing_Idx];
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               j = sigRing_Idx + 1;
               while( j + 3 < optInSignalPeriod ) {
                  t1 += sigRing[j];
                  t2 += sigRing[j + 1];
                  t3 += sigRing[j + 2];
                  t0 += sigRing[j + 3];
                  j += 4;
               }
               if( j < optInSignalPeriod ) {
                  t1 += sigRing[j];
               }
               if( j + 1 < optInSignalPeriod ) {
                  t2 += sigRing[j + 1];
               }
               if( j + 2 < optInSignalPeriod ) {
                  t3 += sigRing[j + 2];
               }
               for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               j = 0;
               while( j + 3 < sigRing_Idx ) {
                  t0 += sigRing[j];
                  t1 += sigRing[j + 1];
                  t2 += sigRing[j + 2];
                  t3 += sigRing[j + 3];
                  j += 4;
               }
               if( j < sigRing_Idx ) {
                  t0 += sigRing[j];
               }
               if( j + 1 < sigRing_Idx ) {
                  t1 += sigRing[j + 1];
               }
               if( j + 2 < sigRing_Idx ) {
                  t2 += sigRing[j + 2];
               }
               for( j = sigRing_Idx & 3; j > 0; j -= 1 ) {
                  tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = tempReal;
               }
               sigTotal = t0 + t1 + (t2 + t3);
               sigNext += sigInterval;
            }
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Know Sure Thing: Martin J. Pring's momentum oscillator, a weighted sum of
    * four smoothed rates of change with a moving-average signal line. Each leg
    * smooths a rate of change over a different span, and the longer legs carry
    * the larger weights, so the line follows the dominant trend while the short
    * legs make it turn early. Readings above zero mean the combined momentum is
    * positive. The usual signals are the line crossing its signal line and the
    * line changing direction. The level is unbounded, and the usual comparison
    * is against the line's own history.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/kst">ta-lib.org/functions/kst</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The price each rate of change looks back to is its divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.</li>
    * <li>The weights are 1 to 4 and nothing divides by their total. Pring's daily table prints each leg's SMA period times its weight (a total of 120) only to show how much the longest leg dominates.</li>
    * <li>Both outputs start at the first bar where the signal line exists, so the first few bars where the KST line alone is defined are not emitted. Setting the signal period to 1 returns the line from its own first bar, and the signal output is then a copy of it.</li>
    * <li>Each rate of change follows {@code ROC}: a zero price in the denominator makes that term 0.</li>
    * <li>The legs can be in any order. The weights go with leg position, not with the length of the rate of change.</li>
    * <li>Pring's daily page uses a 10-day signal. The default signal period follows the charting platforms instead.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#kstLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price series (canonically the close)
    * @param optInROC1Period Rate-of-change period of leg 1 (weight 1) (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC2Period Rate-of-change period of leg 2 (weight 2) (default
    *        15; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC3Period Rate-of-change period of leg 3 (weight 3) (default
    *        20; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC4Period Rate-of-change period of leg 4 (weight 4) (default
    *        30; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSMA1Period Simple-moving-average period smoothing leg 1
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA2Period Simple-moving-average period smoothing leg 2
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA3Period Simple-moving-average period smoothing leg 3
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA4Period Simple-moving-average period smoothing leg 4
    *        (default 15; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Simple-moving-average period of the signal line
    *        (default 9; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outKST Know Sure Thing line. Must hold at least
    *        {@code endIdx - max(startIdx, kstLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outKSTSignal Simple moving average of the line. Must hold at least
    *        {@code endIdx - max(startIdx, kstLookback(...)) + 1} values, and never be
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
    * @see Core#kstext
    * @see Core#roc
    * @see Core#sma
    * @see Core#coppock
    * @see Core#macd
    */
   public OutRange kst( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInROC1Period,
                        int optInROC2Period,
                        int optInROC3Period,
                        int optInROC4Period,
                        int optInSMA1Period,
                        int optInSMA2Period,
                        int optInSMA3Period,
                        int optInSMA4Period,
                        int optInSignalPeriod,
                        double outKST[],
                        double outKSTSignal[] )
   {
      requireIndexRange("KST", startIdx, endIdx);
      int guardStart = clampedStart("KST", startIdx, kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("KST", "inReal", inReal, guardInLen);
      requireLength("KST", "outKST", outKST, guardOutLen);
      requireLength("KST", "outKSTSignal", outKSTSignal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = kstImpl(startIdx, endIdx, inReal, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("KST", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Know Sure Thing: Martin J. Pring's momentum oscillator, a weighted sum of
    * four smoothed rates of change with a moving-average signal line. Each leg
    * smooths a rate of change over a different span, and the longer legs carry
    * the larger weights, so the line follows the dominant trend while the short
    * legs make it turn early. Readings above zero mean the combined momentum is
    * positive. The usual signals are the line crossing its signal line and the
    * line changing direction. The level is unbounded, and the usual comparison
    * is against the line's own history.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/kst">ta-lib.org/functions/kst</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The price each rate of change looks back to is its divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.</li>
    * <li>The weights are 1 to 4 and nothing divides by their total. Pring's daily table prints each leg's SMA period times its weight (a total of 120) only to show how much the longest leg dominates.</li>
    * <li>Both outputs start at the first bar where the signal line exists, so the first few bars where the KST line alone is defined are not emitted. Setting the signal period to 1 returns the line from its own first bar, and the signal output is then a copy of it.</li>
    * <li>Each rate of change follows {@code ROC}: a zero price in the denominator makes that term 0.</li>
    * <li>The legs can be in any order. The weights go with leg position, not with the length of the rate of change.</li>
    * <li>Pring's daily page uses a 10-day signal. The default signal period follows the charting platforms instead.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#kstLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price series (canonically the close)
    * @param optInROC1Period Rate-of-change period of leg 1 (weight 1) (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC2Period Rate-of-change period of leg 2 (weight 2) (default
    *        15; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC3Period Rate-of-change period of leg 3 (weight 3) (default
    *        20; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInROC4Period Rate-of-change period of leg 4 (weight 4) (default
    *        30; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInSMA1Period Simple-moving-average period smoothing leg 1
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA2Period Simple-moving-average period smoothing leg 2
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA3Period Simple-moving-average period smoothing leg 3
    *        (default 10; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSMA4Period Simple-moving-average period smoothing leg 4
    *        (default 15; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSignalPeriod Simple-moving-average period of the signal line
    *        (default 9; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outKST Know Sure Thing line. Must hold at least
    *        {@code endIdx - max(startIdx, kstLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @param outKSTSignal Simple moving average of the line. Must hold at least
    *        {@code endIdx - max(startIdx, kstLookback(...)) + 1} values, and never be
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
    * @see Core#kstext
    * @see Core#roc
    * @see Core#sma
    * @see Core#coppock
    * @see Core#macd
    */
   public OutRange kst( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInROC1Period,
                        int optInROC2Period,
                        int optInROC3Period,
                        int optInROC4Period,
                        int optInSMA1Period,
                        int optInSMA2Period,
                        int optInSMA3Period,
                        int optInSMA4Period,
                        int optInSignalPeriod,
                        double outKST[],
                        double outKSTSignal[] )
   {
      requireIndexRange("KST", startIdx, endIdx);
      int guardStart = clampedStart("KST", startIdx, kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("KST", "inReal", inReal, guardInLen);
      requireLength("KST", "outKST", outKST, guardOutLen);
      requireLength("KST", "outKSTSignal", outKSTSignal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = kstImpl(startIdx, endIdx, inReal, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("KST", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using kst_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live KST stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#kst} over the same series.
    * Open with {@link Core#kstOpen}; there is no close — the handle is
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
   public static final class KstStream {
      private int optInSMA1Period;
      private double optInSMA1PeriodReal;
      private int optInSMA2Period;
      private double optInSMA2PeriodReal;
      private int optInSMA3Period;
      private double optInSMA3PeriodReal;
      private int optInSMA4Period;
      private double optInSMA4PeriodReal;
      private int optInSignalPeriod;
      private double optInSignalPeriodReal;
      private double total1;
      private double total2;
      private double total3;
      private double total4;
      private double sigTotal;
      private int ring1_Idx;
      private int ring2_Idx;
      private int ring3_Idx;
      private int ring4_Idx;
      private int sigRing_Idx;
      private int maxIdx_ring1;
      private int maxIdx_ring2;
      private int maxIdx_ring3;
      private int maxIdx_ring4;
      private int maxIdx_sigRing;
      private int interval1Mask;
      private int barsUntil1Residue;
      private int interval2Mask;
      private int barsUntil2Residue;
      private int interval3Mask;
      private int barsUntil3Residue;
      private int interval4Mask;
      private int barsUntil4Residue;
      private int sigIntervalMask;
      private int advancedCount;
      private int ringPos_den1;
      private int ringCap_den1;
      private double[] ring_den1_inReal;
      private int ringPos_den2;
      private int ringCap_den2;
      private double[] ring_den2_inReal;
      private int ringPos_den3;
      private int ringCap_den3;
      private double[] ring_den3_inReal;
      private int ringPos_den4;
      private int ringCap_den4;
      private double[] ring_den4_inReal;
      private double[] cb_ring1;
      private double[] cb_ring2;
      private double[] cb_ring3;
      private double[] cb_ring4;
      private double[] cb_sigRing;
      private double cur_outKST;
      private double cur_outKSTSignal;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private KstStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#kst} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(KstOut)} keeps answering the previous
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
            throw failure("KST advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private KstStream( KstStream other ) {
         this.optInSMA1Period = other.optInSMA1Period;
         this.optInSMA1PeriodReal = other.optInSMA1PeriodReal;
         this.optInSMA2Period = other.optInSMA2Period;
         this.optInSMA2PeriodReal = other.optInSMA2PeriodReal;
         this.optInSMA3Period = other.optInSMA3Period;
         this.optInSMA3PeriodReal = other.optInSMA3PeriodReal;
         this.optInSMA4Period = other.optInSMA4Period;
         this.optInSMA4PeriodReal = other.optInSMA4PeriodReal;
         this.optInSignalPeriod = other.optInSignalPeriod;
         this.optInSignalPeriodReal = other.optInSignalPeriodReal;
         this.total1 = other.total1;
         this.total2 = other.total2;
         this.total3 = other.total3;
         this.total4 = other.total4;
         this.sigTotal = other.sigTotal;
         this.ring1_Idx = other.ring1_Idx;
         this.ring2_Idx = other.ring2_Idx;
         this.ring3_Idx = other.ring3_Idx;
         this.ring4_Idx = other.ring4_Idx;
         this.sigRing_Idx = other.sigRing_Idx;
         this.maxIdx_ring1 = other.maxIdx_ring1;
         this.maxIdx_ring2 = other.maxIdx_ring2;
         this.maxIdx_ring3 = other.maxIdx_ring3;
         this.maxIdx_ring4 = other.maxIdx_ring4;
         this.maxIdx_sigRing = other.maxIdx_sigRing;
         this.interval1Mask = other.interval1Mask;
         this.barsUntil1Residue = other.barsUntil1Residue;
         this.interval2Mask = other.interval2Mask;
         this.barsUntil2Residue = other.barsUntil2Residue;
         this.interval3Mask = other.interval3Mask;
         this.barsUntil3Residue = other.barsUntil3Residue;
         this.interval4Mask = other.interval4Mask;
         this.barsUntil4Residue = other.barsUntil4Residue;
         this.sigIntervalMask = other.sigIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_den1 = other.ringPos_den1;
         this.ringCap_den1 = other.ringCap_den1;
         this.ring_den1_inReal = other.ring_den1_inReal.clone();
         this.ringPos_den2 = other.ringPos_den2;
         this.ringCap_den2 = other.ringCap_den2;
         this.ring_den2_inReal = other.ring_den2_inReal.clone();
         this.ringPos_den3 = other.ringPos_den3;
         this.ringCap_den3 = other.ringCap_den3;
         this.ring_den3_inReal = other.ring_den3_inReal.clone();
         this.ringPos_den4 = other.ringPos_den4;
         this.ringCap_den4 = other.ringCap_den4;
         this.ring_den4_inReal = other.ring_den4_inReal.clone();
         this.cb_ring1 = other.cb_ring1.clone();
         this.cb_ring2 = other.cb_ring2.clone();
         this.cb_ring3 = other.cb_ring3.clone();
         this.cb_ring4 = other.cb_ring4.clone();
         this.cb_sigRing = other.cb_sigRing.clone();
         this.cur_outKST = other.cur_outKST;
         this.cur_outKSTSignal = other.cur_outKSTSignal;
         this.nextEvent = other.nextEvent;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(KstOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, KstOut out ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inReal) ) {
            requireArgument("KST update", "out", out);
            Core.kstStepImpl(this, inReal);
            this.outRangeCount++;
         } else {
            updateEvent(inReal, out);
         }
         out.kst = this.cur_outKST;
         out.kstSignal = this.cur_outKSTSignal;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.interval1Mask) == this.barsUntil1Residue )
            this.total1 = kstRefresh(this);
         int next = this.outRangeCount + ((this.barsUntil1Residue + this.advancedCount - this.outRangeCount - 1) & this.interval1Mask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.interval2Mask) == this.barsUntil2Residue )
            this.total2 = kstRefresh2(this);
         next = this.outRangeCount + ((this.barsUntil2Residue + this.advancedCount - this.outRangeCount - 1) & this.interval2Mask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.interval3Mask) == this.barsUntil3Residue )
            this.total3 = kstRefresh3(this);
         next = this.outRangeCount + ((this.barsUntil3Residue + this.advancedCount - this.outRangeCount - 1) & this.interval3Mask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.interval4Mask) == this.barsUntil4Residue )
            this.total4 = kstRefresh4(this);
         next = this.outRangeCount + ((this.barsUntil4Residue + this.advancedCount - this.outRangeCount - 1) & this.interval4Mask);
         if( next < nextEvent )
            nextEvent = next;
         if( ((this.outRangeCount - this.advancedCount) & this.sigIntervalMask) == 0 )
            this.sigTotal = kstRefresh5(this);
         next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.sigIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inReal, KstOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("KST update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("KST update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("KST update", "inReal");
         Core.kstStepImpl(this, inReal);
         this.outRangeCount++;
         runEvents();
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inReal, KstOut out ) {
         requireArgument("KST peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("KST peek", "inReal");
         KstStream sp = this;
         double prior;
         double roc;
         double kst;
         double sig;
         double sum;
         double rcma1;
         double rcma2;
         double rcma3;
         double rcma4;
         double cur_outKST;
         double cur_outKSTSignal;
         int ring1_Idx = sp.ring1_Idx;
         int ring2_Idx = sp.ring2_Idx;
         int ring3_Idx = sp.ring3_Idx;
         int ring4_Idx = sp.ring4_Idx;
         int sigRing_Idx = sp.sigRing_Idx;
         double sigTotal = sp.sigTotal;
         double total1 = sp.total1;
         double total2 = sp.total2;
         double total3 = sp.total3;
         double total4 = sp.total4;
         int pkSlot0 = -1;
         double pkVal0 = 0.0;
         int pkSlot1 = -1;
         double pkVal1 = 0.0;
         int pkSlot2 = -1;
         double pkVal2 = 0.0;
         int pkSlot3 = -1;
         double pkVal3 = 0.0;
         if( sp.ringCap_den1 == 0 ) {
            pkSlot0 = 0;
            pkVal0 = inReal;
         }
         if( sp.ringCap_den2 == 0 ) {
            pkSlot1 = 0;
            pkVal1 = inReal;
         }
         if( sp.ringCap_den3 == 0 ) {
            pkSlot2 = 0;
            pkVal2 = inReal;
         }
         if( sp.ringCap_den4 == 0 ) {
            pkSlot3 = 0;
            pkVal3 = inReal;
         }
         prior = (sp.ringPos_den1 != pkSlot0) ? sp.ring_den1_inReal[sp.ringPos_den1] : pkVal0;
         roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
         sum = total1 + (roc - sp.cb_ring1[ring1_Idx]);
         rcma1 = (sp.optInSMA1Period == 1) ? roc : sum / (double)sp.optInSMA1Period;
         prior = (sp.ringPos_den2 != pkSlot1) ? sp.ring_den2_inReal[sp.ringPos_den2] : pkVal1;
         roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
         sum = total2 + (roc - sp.cb_ring2[ring2_Idx]);
         rcma2 = (sp.optInSMA2Period == 1) ? roc : sum / (double)sp.optInSMA2Period;
         prior = (sp.ringPos_den3 != pkSlot2) ? sp.ring_den3_inReal[sp.ringPos_den3] : pkVal2;
         roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
         sum = total3 + (roc - sp.cb_ring3[ring3_Idx]);
         rcma3 = (sp.optInSMA3Period == 1) ? roc : sum / (double)sp.optInSMA3Period;
         prior = (sp.ringPos_den4 != pkSlot3) ? sp.ring_den4_inReal[sp.ringPos_den4] : pkVal3;
         roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
         sum = total4 + (roc - sp.cb_ring4[ring4_Idx]);
         rcma4 = (sp.optInSMA4Period == 1) ? roc : sum / (double)sp.optInSMA4Period;
         kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
         sum = sigTotal + (kst - sp.cb_sigRing[sigRing_Idx]);
         sig = (sp.optInSignalPeriod == 1) ? kst : sum / (double)sp.optInSignalPeriod;
         cur_outKST = kst;
         cur_outKSTSignal = sig;
         out.kst = cur_outKST;
         out.kstSignal = cur_outKSTSignal;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( KstOut out ) {
         requireArgument("KST value", "out", out);
         out.kst = this.cur_outKST;
         out.kstSignal = this.cur_outKSTSignal;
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
      public KstStream clone() {
         return new KstStream(this);
      }
   }

   /**
    * The outputs of one KST bar, written by the stream into an object the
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
   public static final class KstOut {
      /** Know Sure Thing line. */
      public double kst;
      /** Simple moving average of the line. */
      public double kstSignal;
   }
   private static double kstRefresh( KstStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = sp.cb_ring1[sp.ring1_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sp.ring1_Idx + 1;
      while( j + 3 < sp.optInSMA1Period ) {
         t1 += sp.cb_ring1[j];
         t2 += sp.cb_ring1[j + 1];
         t3 += sp.cb_ring1[j + 2];
         t0 += sp.cb_ring1[j + 3];
         j += 4;
      }
      if( j < sp.optInSMA1Period ) {
         t1 += sp.cb_ring1[j];
      }
      if( j + 1 < sp.optInSMA1Period ) {
         t2 += sp.cb_ring1[j + 1];
      }
      if( j + 2 < sp.optInSMA1Period ) {
         t3 += sp.cb_ring1[j + 2];
      }
      for( j = (sp.optInSMA1Period - sp.ring1_Idx) & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      j = 0;
      while( j + 3 < sp.ring1_Idx ) {
         t0 += sp.cb_ring1[j];
         t1 += sp.cb_ring1[j + 1];
         t2 += sp.cb_ring1[j + 2];
         t3 += sp.cb_ring1[j + 3];
         j += 4;
      }
      if( j < sp.ring1_Idx ) {
         t0 += sp.cb_ring1[j];
      }
      if( j + 1 < sp.ring1_Idx ) {
         t1 += sp.cb_ring1[j + 1];
      }
      if( j + 2 < sp.ring1_Idx ) {
         t2 += sp.cb_ring1[j + 2];
      }
      for( j = sp.ring1_Idx & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static double kstRefresh2( KstStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = sp.cb_ring2[sp.ring2_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sp.ring2_Idx + 1;
      while( j + 3 < sp.optInSMA2Period ) {
         t1 += sp.cb_ring2[j];
         t2 += sp.cb_ring2[j + 1];
         t3 += sp.cb_ring2[j + 2];
         t0 += sp.cb_ring2[j + 3];
         j += 4;
      }
      if( j < sp.optInSMA2Period ) {
         t1 += sp.cb_ring2[j];
      }
      if( j + 1 < sp.optInSMA2Period ) {
         t2 += sp.cb_ring2[j + 1];
      }
      if( j + 2 < sp.optInSMA2Period ) {
         t3 += sp.cb_ring2[j + 2];
      }
      for( j = (sp.optInSMA2Period - sp.ring2_Idx) & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      j = 0;
      while( j + 3 < sp.ring2_Idx ) {
         t0 += sp.cb_ring2[j];
         t1 += sp.cb_ring2[j + 1];
         t2 += sp.cb_ring2[j + 2];
         t3 += sp.cb_ring2[j + 3];
         j += 4;
      }
      if( j < sp.ring2_Idx ) {
         t0 += sp.cb_ring2[j];
      }
      if( j + 1 < sp.ring2_Idx ) {
         t1 += sp.cb_ring2[j + 1];
      }
      if( j + 2 < sp.ring2_Idx ) {
         t2 += sp.cb_ring2[j + 2];
      }
      for( j = sp.ring2_Idx & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static double kstRefresh3( KstStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = sp.cb_ring3[sp.ring3_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sp.ring3_Idx + 1;
      while( j + 3 < sp.optInSMA3Period ) {
         t1 += sp.cb_ring3[j];
         t2 += sp.cb_ring3[j + 1];
         t3 += sp.cb_ring3[j + 2];
         t0 += sp.cb_ring3[j + 3];
         j += 4;
      }
      if( j < sp.optInSMA3Period ) {
         t1 += sp.cb_ring3[j];
      }
      if( j + 1 < sp.optInSMA3Period ) {
         t2 += sp.cb_ring3[j + 1];
      }
      if( j + 2 < sp.optInSMA3Period ) {
         t3 += sp.cb_ring3[j + 2];
      }
      for( j = (sp.optInSMA3Period - sp.ring3_Idx) & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      j = 0;
      while( j + 3 < sp.ring3_Idx ) {
         t0 += sp.cb_ring3[j];
         t1 += sp.cb_ring3[j + 1];
         t2 += sp.cb_ring3[j + 2];
         t3 += sp.cb_ring3[j + 3];
         j += 4;
      }
      if( j < sp.ring3_Idx ) {
         t0 += sp.cb_ring3[j];
      }
      if( j + 1 < sp.ring3_Idx ) {
         t1 += sp.cb_ring3[j + 1];
      }
      if( j + 2 < sp.ring3_Idx ) {
         t2 += sp.cb_ring3[j + 2];
      }
      for( j = sp.ring3_Idx & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static double kstRefresh4( KstStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = sp.cb_ring4[sp.ring4_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sp.ring4_Idx + 1;
      while( j + 3 < sp.optInSMA4Period ) {
         t1 += sp.cb_ring4[j];
         t2 += sp.cb_ring4[j + 1];
         t3 += sp.cb_ring4[j + 2];
         t0 += sp.cb_ring4[j + 3];
         j += 4;
      }
      if( j < sp.optInSMA4Period ) {
         t1 += sp.cb_ring4[j];
      }
      if( j + 1 < sp.optInSMA4Period ) {
         t2 += sp.cb_ring4[j + 1];
      }
      if( j + 2 < sp.optInSMA4Period ) {
         t3 += sp.cb_ring4[j + 2];
      }
      for( j = (sp.optInSMA4Period - sp.ring4_Idx) & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      j = 0;
      while( j + 3 < sp.ring4_Idx ) {
         t0 += sp.cb_ring4[j];
         t1 += sp.cb_ring4[j + 1];
         t2 += sp.cb_ring4[j + 2];
         t3 += sp.cb_ring4[j + 3];
         j += 4;
      }
      if( j < sp.ring4_Idx ) {
         t0 += sp.cb_ring4[j];
      }
      if( j + 1 < sp.ring4_Idx ) {
         t1 += sp.cb_ring4[j + 1];
      }
      if( j + 2 < sp.ring4_Idx ) {
         t2 += sp.cb_ring4[j + 2];
      }
      for( j = sp.ring4_Idx & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static double kstRefresh5( KstStream sp )
   {
      double tempReal;
      double t0;
      double t1;
      double t2;
      double t3;
      int j;
      t0 = sp.cb_sigRing[sp.sigRing_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sp.sigRing_Idx + 1;
      while( j + 3 < sp.optInSignalPeriod ) {
         t1 += sp.cb_sigRing[j];
         t2 += sp.cb_sigRing[j + 1];
         t3 += sp.cb_sigRing[j + 2];
         t0 += sp.cb_sigRing[j + 3];
         j += 4;
      }
      if( j < sp.optInSignalPeriod ) {
         t1 += sp.cb_sigRing[j];
      }
      if( j + 1 < sp.optInSignalPeriod ) {
         t2 += sp.cb_sigRing[j + 1];
      }
      if( j + 2 < sp.optInSignalPeriod ) {
         t3 += sp.cb_sigRing[j + 2];
      }
      for( j = (sp.optInSignalPeriod - sp.sigRing_Idx) & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      j = 0;
      while( j + 3 < sp.sigRing_Idx ) {
         t0 += sp.cb_sigRing[j];
         t1 += sp.cb_sigRing[j + 1];
         t2 += sp.cb_sigRing[j + 2];
         t3 += sp.cb_sigRing[j + 3];
         j += 4;
      }
      if( j < sp.sigRing_Idx ) {
         t0 += sp.cb_sigRing[j];
      }
      if( j + 1 < sp.sigRing_Idx ) {
         t1 += sp.cb_sigRing[j + 1];
      }
      if( j + 2 < sp.sigRing_Idx ) {
         t2 += sp.cb_sigRing[j + 2];
      }
      for( j = sp.sigRing_Idx & 3; j > 0; j -= 1 ) {
         tempReal = t0;
         t0 = t1;
         t1 = t2;
         t2 = t3;
         t3 = tempReal;
      }
      return t0 + t1 + (t2 + t3);
   }

   private static void kstStepImpl( KstStream sp, double inReal )
   {
      double prior;
      double roc;
      double kst;
      double sig;
      double sum;
      double rcma1;
      double rcma2;
      double rcma3;
      double rcma4;
      int ringPosL_den1;
      int ringPosL_den2;
      int ringPosL_den3;
      int ringPosL_den4;
      if( sp.ringCap_den1 == 0 ) {
         sp.ring_den1_inReal[0] = inReal;
      }
      if( sp.ringCap_den2 == 0 ) {
         sp.ring_den2_inReal[0] = inReal;
      }
      if( sp.ringCap_den3 == 0 ) {
         sp.ring_den3_inReal[0] = inReal;
      }
      if( sp.ringCap_den4 == 0 ) {
         sp.ring_den4_inReal[0] = inReal;
      }
      prior = sp.ring_den1_inReal[sp.ringPos_den1];
      roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
      sum = sp.total1 + (roc - sp.cb_ring1[sp.ring1_Idx]);
      sp.total1 = sum;
      rcma1 = (sp.optInSMA1Period == 1) ? roc : sum / sp.optInSMA1PeriodReal;
      sp.cb_ring1[sp.ring1_Idx] = roc;
      sp.ring1_Idx = sp.ring1_Idx + 1;
      if( sp.ring1_Idx > sp.maxIdx_ring1 ) {
         sp.ring1_Idx = 0;
      }
      prior = sp.ring_den2_inReal[sp.ringPos_den2];
      roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
      sum = sp.total2 + (roc - sp.cb_ring2[sp.ring2_Idx]);
      sp.total2 = sum;
      rcma2 = (sp.optInSMA2Period == 1) ? roc : sum / sp.optInSMA2PeriodReal;
      sp.cb_ring2[sp.ring2_Idx] = roc;
      sp.ring2_Idx = sp.ring2_Idx + 1;
      if( sp.ring2_Idx > sp.maxIdx_ring2 ) {
         sp.ring2_Idx = 0;
      }
      prior = sp.ring_den3_inReal[sp.ringPos_den3];
      roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
      sum = sp.total3 + (roc - sp.cb_ring3[sp.ring3_Idx]);
      sp.total3 = sum;
      rcma3 = (sp.optInSMA3Period == 1) ? roc : sum / sp.optInSMA3PeriodReal;
      sp.cb_ring3[sp.ring3_Idx] = roc;
      sp.ring3_Idx = sp.ring3_Idx + 1;
      if( sp.ring3_Idx > sp.maxIdx_ring3 ) {
         sp.ring3_Idx = 0;
      }
      prior = sp.ring_den4_inReal[sp.ringPos_den4];
      roc = (prior != 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
      sum = sp.total4 + (roc - sp.cb_ring4[sp.ring4_Idx]);
      sp.total4 = sum;
      rcma4 = (sp.optInSMA4Period == 1) ? roc : sum / sp.optInSMA4PeriodReal;
      sp.cb_ring4[sp.ring4_Idx] = roc;
      sp.ring4_Idx = sp.ring4_Idx + 1;
      if( sp.ring4_Idx > sp.maxIdx_ring4 ) {
         sp.ring4_Idx = 0;
      }
      kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
      sum = sp.sigTotal + (kst - sp.cb_sigRing[sp.sigRing_Idx]);
      sp.sigTotal = sum;
      sig = (sp.optInSignalPeriod == 1) ? kst : sum / sp.optInSignalPeriodReal;
      sp.cb_sigRing[sp.sigRing_Idx] = kst;
      sp.sigRing_Idx = sp.sigRing_Idx + 1;
      if( sp.sigRing_Idx > sp.maxIdx_sigRing ) {
         sp.sigRing_Idx = 0;
      }
      sp.cur_outKST = kst;
      sp.cur_outKSTSignal = sig;
      ringPosL_den1 = sp.ringPos_den1;
      sp.ring_den1_inReal[ringPosL_den1] = inReal;
      ringPosL_den1 = ringPosL_den1 + 1;
      ringPosL_den1 = ringPosL_den1 & (ringPosL_den1 - sp.ringCap_den1 >> 31);
      sp.ringPos_den1 = ringPosL_den1;
      ringPosL_den2 = sp.ringPos_den2;
      sp.ring_den2_inReal[ringPosL_den2] = inReal;
      ringPosL_den2 = ringPosL_den2 + 1;
      ringPosL_den2 = ringPosL_den2 & (ringPosL_den2 - sp.ringCap_den2 >> 31);
      sp.ringPos_den2 = ringPosL_den2;
      ringPosL_den3 = sp.ringPos_den3;
      sp.ring_den3_inReal[ringPosL_den3] = inReal;
      ringPosL_den3 = ringPosL_den3 + 1;
      ringPosL_den3 = ringPosL_den3 & (ringPosL_den3 - sp.ringCap_den3 >> 31);
      sp.ringPos_den3 = ringPosL_den3;
      ringPosL_den4 = sp.ringPos_den4;
      sp.ring_den4_inReal[ringPosL_den4] = inReal;
      ringPosL_den4 = ringPosL_den4 + 1;
      ringPosL_den4 = ringPosL_den4 & (ringPosL_den4 - sp.ringCap_den4 >> 31);
      sp.ringPos_den4 = ringPosL_den4;
   }
   private RetCode kstOpenImpl( KstStream sp, double inReal[], int startIdx, int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outKST[], double outKSTSignal[], int outStride )
   {
      int outIdx;
      int inIdx;
      int lookbackTotal;
      int sigStart;
      int den1;
      int den2;
      int den3;
      int den4;
      double prior = 0;
      double roc = 0;
      double kst;
      double sig = 0;
      double sum = 0;
      double total1;
      double total2;
      double total3;
      double total4;
      double sigTotal;
      double rcma1;
      double rcma2;
      double rcma3;
      double rcma4;
      double tempReal = 0;
      double t0 = 0;
      double t1 = 0;
      double t2 = 0;
      double t3 = 0;
      int j = 0;
      int interval1;
      int interval2;
      int interval3;
      int interval4;
      int sigInterval;
      int barsUntil1;
      int barsUntil2;
      int barsUntil3;
      int barsUntil4;
      int barsUntilSig;
      double[] ring1;
      int ring1_Idx = 0;
      int maxIdx_ring1 = 0;
      double[] ring2;
      int ring2_Idx = 0;
      int maxIdx_ring2 = 0;
      double[] ring3;
      int ring3_Idx = 0;
      int maxIdx_ring3 = 0;
      double[] ring4;
      int ring4_Idx = 0;
      int maxIdx_ring4 = 0;
      double[] sigRing;
      int sigRing_Idx = 0;
      int maxIdx_sigRing = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInROC1Period == Integer.MIN_VALUE ) {
         optInROC1Period = 10;
      } else if( optInROC1Period < 1 || optInROC1Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC2Period == Integer.MIN_VALUE ) {
         optInROC2Period = 15;
      } else if( optInROC2Period < 1 || optInROC2Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC3Period == Integer.MIN_VALUE ) {
         optInROC3Period = 20;
      } else if( optInROC3Period < 1 || optInROC3Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInROC4Period == Integer.MIN_VALUE ) {
         optInROC4Period = 30;
      } else if( optInROC4Period < 1 || optInROC4Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA1Period == Integer.MIN_VALUE ) {
         optInSMA1Period = 10;
      } else if( optInSMA1Period < 1 || optInSMA1Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA2Period == Integer.MIN_VALUE ) {
         optInSMA2Period = 10;
      } else if( optInSMA2Period < 1 || optInSMA2Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA3Period == Integer.MIN_VALUE ) {
         optInSMA3Period = 10;
      } else if( optInSMA3Period < 1 || optInSMA3Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSMA4Period == Integer.MIN_VALUE ) {
         optInSMA4Period = 15;
      } else if( optInSMA4Period < 1 || optInSMA4Period > 100000 ) {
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
      lookbackTotal = kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInSMA1Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring1 = new double[optInSMA1Period];
      maxIdx_ring1 = (optInSMA1Period)-1;
      ring1_Idx = 0;
      if( optInSMA2Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring2 = new double[optInSMA2Period];
      maxIdx_ring2 = (optInSMA2Period)-1;
      ring2_Idx = 0;
      if( optInSMA3Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring3 = new double[optInSMA3Period];
      maxIdx_ring3 = (optInSMA3Period)-1;
      ring3_Idx = 0;
      if( optInSMA4Period < 1 ) return RetCode.INTERNAL_ERROR;
      ring4 = new double[optInSMA4Period];
      maxIdx_ring4 = (optInSMA4Period)-1;
      ring4_Idx = 0;
      if( optInSignalPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sigRing = new double[optInSignalPeriod];
      maxIdx_sigRing = (optInSignalPeriod)-1;
      sigRing_Idx = 0;
      sigStart = startIdx - (optInSignalPeriod - 1);
      sigTotal = 0.0;
      total4 = sigTotal;
      total3 = total4;
      total2 = total3;
      total1 = total2;
      inIdx = sigStart - (optInSMA1Period - 1);
      den1 = inIdx - optInROC1Period;
      while( inIdx <= sigStart ) {
         prior = inReal[den1];
         den1 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total1 += roc;
         ring1[ring1_Idx] = roc;
         ring1_Idx++;
         if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
         inIdx += 1;
      }
      inIdx = sigStart - (optInSMA2Period - 1);
      den2 = inIdx - optInROC2Period;
      while( inIdx <= sigStart ) {
         prior = inReal[den2];
         den2 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total2 += roc;
         ring2[ring2_Idx] = roc;
         ring2_Idx++;
         if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
         inIdx += 1;
      }
      inIdx = sigStart - (optInSMA3Period - 1);
      den3 = inIdx - optInROC3Period;
      while( inIdx <= sigStart ) {
         prior = inReal[den3];
         den3 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total3 += roc;
         ring3[ring3_Idx] = roc;
         ring3_Idx++;
         if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
         inIdx += 1;
      }
      inIdx = sigStart - (optInSMA4Period - 1);
      den4 = inIdx - optInROC4Period;
      while( inIdx <= sigStart ) {
         prior = inReal[den4];
         den4 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         total4 += roc;
         ring4[ring4_Idx] = roc;
         ring4_Idx++;
         if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
         inIdx += 1;
      }
      interval1 = 4096;
      while( interval1 < 32 * optInSMA1Period ) {
         interval1 <<= 1;
      }
      interval2 = 4096;
      while( interval2 < 32 * optInSMA2Period ) {
         interval2 <<= 1;
      }
      interval3 = 4096;
      while( interval3 < 32 * optInSMA3Period ) {
         interval3 <<= 1;
      }
      interval4 = 4096;
      while( interval4 < 32 * optInSMA4Period ) {
         interval4 <<= 1;
      }
      sigInterval = 4096;
      while( sigInterval < 32 * optInSignalPeriod ) {
         sigInterval <<= 1;
      }
      /* sigStart's bar ends each leg's seed, as in sma.c's stream. */
      rcma1 = total1 / (double)optInSMA1Period;
      rcma2 = total2 / (double)optInSMA2Period;
      rcma3 = total3 / (double)optInSMA3Period;
      rcma4 = total4 / (double)optInSMA4Period;
      inIdx = sigStart;
      kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
      sigTotal += kst;
      sigRing[sigRing_Idx] = kst;
      sigRing_Idx++;
      if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
      inIdx += 1;
      barsUntil1 = interval1;
      barsUntil2 = interval2;
      barsUntil3 = interval3;
      barsUntil4 = interval4;
      /* The legs' re-sums count from sigStart, so they run through the bars
       * before the first output too.
       */
      while( inIdx <= startIdx ) {
         barsUntil1 -= 1;
         if( barsUntil1 <= 0 ) {
            barsUntil1 = interval1;
            t0 = ring1[ring1_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring1_Idx + 1;
            while( j + 3 < optInSMA1Period ) {
               t1 += ring1[j];
               t2 += ring1[j + 1];
               t3 += ring1[j + 2];
               t0 += ring1[j + 3];
               j += 4;
            }
            if( j < optInSMA1Period ) {
               t1 += ring1[j];
            }
            if( j + 1 < optInSMA1Period ) {
               t2 += ring1[j + 1];
            }
            if( j + 2 < optInSMA1Period ) {
               t3 += ring1[j + 2];
            }
            for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring1_Idx ) {
               t0 += ring1[j];
               t1 += ring1[j + 1];
               t2 += ring1[j + 2];
               t3 += ring1[j + 3];
               j += 4;
            }
            if( j < ring1_Idx ) {
               t0 += ring1[j];
            }
            if( j + 1 < ring1_Idx ) {
               t1 += ring1[j + 1];
            }
            if( j + 2 < ring1_Idx ) {
               t2 += ring1[j + 2];
            }
            for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total1 = t0 + t1 + (t2 + t3);
         }
         barsUntil2 -= 1;
         if( barsUntil2 <= 0 ) {
            barsUntil2 = interval2;
            t0 = ring2[ring2_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring2_Idx + 1;
            while( j + 3 < optInSMA2Period ) {
               t1 += ring2[j];
               t2 += ring2[j + 1];
               t3 += ring2[j + 2];
               t0 += ring2[j + 3];
               j += 4;
            }
            if( j < optInSMA2Period ) {
               t1 += ring2[j];
            }
            if( j + 1 < optInSMA2Period ) {
               t2 += ring2[j + 1];
            }
            if( j + 2 < optInSMA2Period ) {
               t3 += ring2[j + 2];
            }
            for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring2_Idx ) {
               t0 += ring2[j];
               t1 += ring2[j + 1];
               t2 += ring2[j + 2];
               t3 += ring2[j + 3];
               j += 4;
            }
            if( j < ring2_Idx ) {
               t0 += ring2[j];
            }
            if( j + 1 < ring2_Idx ) {
               t1 += ring2[j + 1];
            }
            if( j + 2 < ring2_Idx ) {
               t2 += ring2[j + 2];
            }
            for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total2 = t0 + t1 + (t2 + t3);
         }
         barsUntil3 -= 1;
         if( barsUntil3 <= 0 ) {
            barsUntil3 = interval3;
            t0 = ring3[ring3_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring3_Idx + 1;
            while( j + 3 < optInSMA3Period ) {
               t1 += ring3[j];
               t2 += ring3[j + 1];
               t3 += ring3[j + 2];
               t0 += ring3[j + 3];
               j += 4;
            }
            if( j < optInSMA3Period ) {
               t1 += ring3[j];
            }
            if( j + 1 < optInSMA3Period ) {
               t2 += ring3[j + 1];
            }
            if( j + 2 < optInSMA3Period ) {
               t3 += ring3[j + 2];
            }
            for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring3_Idx ) {
               t0 += ring3[j];
               t1 += ring3[j + 1];
               t2 += ring3[j + 2];
               t3 += ring3[j + 3];
               j += 4;
            }
            if( j < ring3_Idx ) {
               t0 += ring3[j];
            }
            if( j + 1 < ring3_Idx ) {
               t1 += ring3[j + 1];
            }
            if( j + 2 < ring3_Idx ) {
               t2 += ring3[j + 2];
            }
            for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total3 = t0 + t1 + (t2 + t3);
         }
         barsUntil4 -= 1;
         if( barsUntil4 <= 0 ) {
            barsUntil4 = interval4;
            t0 = ring4[ring4_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring4_Idx + 1;
            while( j + 3 < optInSMA4Period ) {
               t1 += ring4[j];
               t2 += ring4[j + 1];
               t3 += ring4[j + 2];
               t0 += ring4[j + 3];
               j += 4;
            }
            if( j < optInSMA4Period ) {
               t1 += ring4[j];
            }
            if( j + 1 < optInSMA4Period ) {
               t2 += ring4[j + 1];
            }
            if( j + 2 < optInSMA4Period ) {
               t3 += ring4[j + 2];
            }
            for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring4_Idx ) {
               t0 += ring4[j];
               t1 += ring4[j + 1];
               t2 += ring4[j + 2];
               t3 += ring4[j + 3];
               j += 4;
            }
            if( j < ring4_Idx ) {
               t0 += ring4[j];
            }
            if( j + 1 < ring4_Idx ) {
               t1 += ring4[j + 1];
            }
            if( j + 2 < ring4_Idx ) {
               t2 += ring4[j + 2];
            }
            for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total4 = t0 + t1 + (t2 + t3);
         }
         prior = inReal[den1];
         den1 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total1 + (roc - ring1[ring1_Idx]);
         total1 = sum;
         rcma1 = (optInSMA1Period == 1) ? roc : sum / (double)optInSMA1Period;
         ring1[ring1_Idx] = roc;
         ring1_Idx++;
         if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
         prior = inReal[den2];
         den2 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total2 + (roc - ring2[ring2_Idx]);
         total2 = sum;
         rcma2 = (optInSMA2Period == 1) ? roc : sum / (double)optInSMA2Period;
         ring2[ring2_Idx] = roc;
         ring2_Idx++;
         if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
         prior = inReal[den3];
         den3 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total3 + (roc - ring3[ring3_Idx]);
         total3 = sum;
         rcma3 = (optInSMA3Period == 1) ? roc : sum / (double)optInSMA3Period;
         ring3[ring3_Idx] = roc;
         ring3_Idx++;
         if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
         prior = inReal[den4];
         den4 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total4 + (roc - ring4[ring4_Idx]);
         total4 = sum;
         rcma4 = (optInSMA4Period == 1) ? roc : sum / (double)optInSMA4Period;
         ring4[ring4_Idx] = roc;
         ring4_Idx++;
         if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
         kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
         sigTotal += kst;
         sigRing[sigRing_Idx] = kst;
         sigRing_Idx++;
         if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
         inIdx += 1;
      }
      outIdx = 0;
      outKST[outIdx * outStride] = kst;
      outKSTSignal[outIdx * outStride] = (optInSignalPeriod == 1) ? kst : sigTotal / (double)optInSignalPeriod;
      outIdx += 1;
      barsUntilSig = sigInterval;
      while( inIdx <= endIdx ) {
         barsUntil1 -= 1;
         if( barsUntil1 <= 0 ) {
            barsUntil1 = interval1;
            t0 = ring1[ring1_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring1_Idx + 1;
            while( j + 3 < optInSMA1Period ) {
               t1 += ring1[j];
               t2 += ring1[j + 1];
               t3 += ring1[j + 2];
               t0 += ring1[j + 3];
               j += 4;
            }
            if( j < optInSMA1Period ) {
               t1 += ring1[j];
            }
            if( j + 1 < optInSMA1Period ) {
               t2 += ring1[j + 1];
            }
            if( j + 2 < optInSMA1Period ) {
               t3 += ring1[j + 2];
            }
            for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring1_Idx ) {
               t0 += ring1[j];
               t1 += ring1[j + 1];
               t2 += ring1[j + 2];
               t3 += ring1[j + 3];
               j += 4;
            }
            if( j < ring1_Idx ) {
               t0 += ring1[j];
            }
            if( j + 1 < ring1_Idx ) {
               t1 += ring1[j + 1];
            }
            if( j + 2 < ring1_Idx ) {
               t2 += ring1[j + 2];
            }
            for( j = ring1_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total1 = t0 + t1 + (t2 + t3);
         }
         barsUntil2 -= 1;
         if( barsUntil2 <= 0 ) {
            barsUntil2 = interval2;
            t0 = ring2[ring2_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring2_Idx + 1;
            while( j + 3 < optInSMA2Period ) {
               t1 += ring2[j];
               t2 += ring2[j + 1];
               t3 += ring2[j + 2];
               t0 += ring2[j + 3];
               j += 4;
            }
            if( j < optInSMA2Period ) {
               t1 += ring2[j];
            }
            if( j + 1 < optInSMA2Period ) {
               t2 += ring2[j + 1];
            }
            if( j + 2 < optInSMA2Period ) {
               t3 += ring2[j + 2];
            }
            for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring2_Idx ) {
               t0 += ring2[j];
               t1 += ring2[j + 1];
               t2 += ring2[j + 2];
               t3 += ring2[j + 3];
               j += 4;
            }
            if( j < ring2_Idx ) {
               t0 += ring2[j];
            }
            if( j + 1 < ring2_Idx ) {
               t1 += ring2[j + 1];
            }
            if( j + 2 < ring2_Idx ) {
               t2 += ring2[j + 2];
            }
            for( j = ring2_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total2 = t0 + t1 + (t2 + t3);
         }
         barsUntil3 -= 1;
         if( barsUntil3 <= 0 ) {
            barsUntil3 = interval3;
            t0 = ring3[ring3_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring3_Idx + 1;
            while( j + 3 < optInSMA3Period ) {
               t1 += ring3[j];
               t2 += ring3[j + 1];
               t3 += ring3[j + 2];
               t0 += ring3[j + 3];
               j += 4;
            }
            if( j < optInSMA3Period ) {
               t1 += ring3[j];
            }
            if( j + 1 < optInSMA3Period ) {
               t2 += ring3[j + 1];
            }
            if( j + 2 < optInSMA3Period ) {
               t3 += ring3[j + 2];
            }
            for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring3_Idx ) {
               t0 += ring3[j];
               t1 += ring3[j + 1];
               t2 += ring3[j + 2];
               t3 += ring3[j + 3];
               j += 4;
            }
            if( j < ring3_Idx ) {
               t0 += ring3[j];
            }
            if( j + 1 < ring3_Idx ) {
               t1 += ring3[j + 1];
            }
            if( j + 2 < ring3_Idx ) {
               t2 += ring3[j + 2];
            }
            for( j = ring3_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total3 = t0 + t1 + (t2 + t3);
         }
         barsUntil4 -= 1;
         if( barsUntil4 <= 0 ) {
            barsUntil4 = interval4;
            t0 = ring4[ring4_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring4_Idx + 1;
            while( j + 3 < optInSMA4Period ) {
               t1 += ring4[j];
               t2 += ring4[j + 1];
               t3 += ring4[j + 2];
               t0 += ring4[j + 3];
               j += 4;
            }
            if( j < optInSMA4Period ) {
               t1 += ring4[j];
            }
            if( j + 1 < optInSMA4Period ) {
               t2 += ring4[j + 1];
            }
            if( j + 2 < optInSMA4Period ) {
               t3 += ring4[j + 2];
            }
            for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring4_Idx ) {
               t0 += ring4[j];
               t1 += ring4[j + 1];
               t2 += ring4[j + 2];
               t3 += ring4[j + 3];
               j += 4;
            }
            if( j < ring4_Idx ) {
               t0 += ring4[j];
            }
            if( j + 1 < ring4_Idx ) {
               t1 += ring4[j + 1];
            }
            if( j + 2 < ring4_Idx ) {
               t2 += ring4[j + 2];
            }
            for( j = ring4_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total4 = t0 + t1 + (t2 + t3);
         }
         barsUntilSig -= 1;
         if( barsUntilSig <= 0 ) {
            barsUntilSig = sigInterval;
            t0 = sigRing[sigRing_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = sigRing_Idx + 1;
            while( j + 3 < optInSignalPeriod ) {
               t1 += sigRing[j];
               t2 += sigRing[j + 1];
               t3 += sigRing[j + 2];
               t0 += sigRing[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod ) {
               t1 += sigRing[j];
            }
            if( j + 1 < optInSignalPeriod ) {
               t2 += sigRing[j + 1];
            }
            if( j + 2 < optInSignalPeriod ) {
               t3 += sigRing[j + 2];
            }
            for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < sigRing_Idx ) {
               t0 += sigRing[j];
               t1 += sigRing[j + 1];
               t2 += sigRing[j + 2];
               t3 += sigRing[j + 3];
               j += 4;
            }
            if( j < sigRing_Idx ) {
               t0 += sigRing[j];
            }
            if( j + 1 < sigRing_Idx ) {
               t1 += sigRing[j + 1];
            }
            if( j + 2 < sigRing_Idx ) {
               t2 += sigRing[j + 2];
            }
            for( j = sigRing_Idx & 3; j > 0; j -= 1 ) {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sigTotal = t0 + t1 + (t2 + t3);
         }
         prior = inReal[den1];
         den1 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total1 + (roc - ring1[ring1_Idx]);
         total1 = sum;
         rcma1 = (optInSMA1Period == 1) ? roc : sum / (double)optInSMA1Period;
         ring1[ring1_Idx] = roc;
         ring1_Idx++;
         if( ring1_Idx > maxIdx_ring1 ) { ring1_Idx = 0; }
         prior = inReal[den2];
         den2 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total2 + (roc - ring2[ring2_Idx]);
         total2 = sum;
         rcma2 = (optInSMA2Period == 1) ? roc : sum / (double)optInSMA2Period;
         ring2[ring2_Idx] = roc;
         ring2_Idx++;
         if( ring2_Idx > maxIdx_ring2 ) { ring2_Idx = 0; }
         prior = inReal[den3];
         den3 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total3 + (roc - ring3[ring3_Idx]);
         total3 = sum;
         rcma3 = (optInSMA3Period == 1) ? roc : sum / (double)optInSMA3Period;
         ring3[ring3_Idx] = roc;
         ring3_Idx++;
         if( ring3_Idx > maxIdx_ring3 ) { ring3_Idx = 0; }
         prior = inReal[den4];
         den4 += 1;
         roc = (prior != 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
         sum = total4 + (roc - ring4[ring4_Idx]);
         total4 = sum;
         rcma4 = (optInSMA4Period == 1) ? roc : sum / (double)optInSMA4Period;
         ring4[ring4_Idx] = roc;
         ring4_Idx++;
         if( ring4_Idx > maxIdx_ring4 ) { ring4_Idx = 0; }
         kst = Math.fma(4.0, rcma4, Math.fma(3.0, rcma3, Math.fma(2.0, rcma2, rcma1)));
         sum = sigTotal + (kst - sigRing[sigRing_Idx]);
         sigTotal = sum;
         sig = (optInSignalPeriod == 1) ? kst : sum / (double)optInSignalPeriod;
         sigRing[sigRing_Idx] = kst;
         sigRing_Idx++;
         if( sigRing_Idx > maxIdx_sigRing ) { sigRing_Idx = 0; }
         outKST[outIdx * outStride] = kst;
         outKSTSignal[outIdx * outStride] = sig;
         outIdx += 1;
         inIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_den1 = inIdx - den1;
      if( cap_den1 < 0 || cap_den1 > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_den1 = (cap_den1 > 0)? cap_den1 : 1;
      double[] capRing_den1_inReal = new double[allocN_den1];
      System.arraycopy(inReal, historyLen - cap_den1, capRing_den1_inReal, 0, cap_den1);
      int cap_den2 = inIdx - den2;
      if( cap_den2 < 0 || cap_den2 > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_den2 = (cap_den2 > 0)? cap_den2 : 1;
      double[] capRing_den2_inReal = new double[allocN_den2];
      System.arraycopy(inReal, historyLen - cap_den2, capRing_den2_inReal, 0, cap_den2);
      int cap_den3 = inIdx - den3;
      if( cap_den3 < 0 || cap_den3 > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_den3 = (cap_den3 > 0)? cap_den3 : 1;
      double[] capRing_den3_inReal = new double[allocN_den3];
      System.arraycopy(inReal, historyLen - cap_den3, capRing_den3_inReal, 0, cap_den3);
      int cap_den4 = inIdx - den4;
      if( cap_den4 < 0 || cap_den4 > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_den4 = (cap_den4 > 0)? cap_den4 : 1;
      double[] capRing_den4_inReal = new double[allocN_den4];
      System.arraycopy(inReal, historyLen - cap_den4, capRing_den4_inReal, 0, cap_den4);
      int capCb_ring1 = maxIdx_ring1 + 1;
      if( capCb_ring1 > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_ring2 = maxIdx_ring2 + 1;
      if( capCb_ring2 > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_ring3 = maxIdx_ring3 + 1;
      if( capCb_ring3 > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_ring4 = maxIdx_ring4 + 1;
      if( capCb_ring4 > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_sigRing = maxIdx_sigRing + 1;
      if( capCb_sigRing > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInSMA1Period = optInSMA1Period;
      sp.optInSMA1PeriodReal = optInSMA1Period;
      sp.optInSMA2Period = optInSMA2Period;
      sp.optInSMA2PeriodReal = optInSMA2Period;
      sp.optInSMA3Period = optInSMA3Period;
      sp.optInSMA3PeriodReal = optInSMA3Period;
      sp.optInSMA4Period = optInSMA4Period;
      sp.optInSMA4PeriodReal = optInSMA4Period;
      sp.optInSignalPeriod = optInSignalPeriod;
      sp.optInSignalPeriodReal = optInSignalPeriod;
      sp.total1 = total1;
      sp.total2 = total2;
      sp.total3 = total3;
      sp.total4 = total4;
      sp.sigTotal = sigTotal;
      sp.ring1_Idx = ring1_Idx;
      sp.ring2_Idx = ring2_Idx;
      sp.ring3_Idx = ring3_Idx;
      sp.ring4_Idx = ring4_Idx;
      sp.sigRing_Idx = sigRing_Idx;
      sp.maxIdx_ring1 = maxIdx_ring1;
      sp.maxIdx_ring2 = maxIdx_ring2;
      sp.maxIdx_ring3 = maxIdx_ring3;
      sp.maxIdx_ring4 = maxIdx_ring4;
      sp.maxIdx_sigRing = maxIdx_sigRing;
      sp.interval1Mask = interval1 - 1;
      sp.barsUntil1Residue = (outIdx + barsUntil1 - 1) & (interval1 - 1);
      sp.interval2Mask = interval2 - 1;
      sp.barsUntil2Residue = (outIdx + barsUntil2 - 1) & (interval2 - 1);
      sp.interval3Mask = interval3 - 1;
      sp.barsUntil3Residue = (outIdx + barsUntil3 - 1) & (interval3 - 1);
      sp.interval4Mask = interval4 - 1;
      sp.barsUntil4Residue = (outIdx + barsUntil4 - 1) & (interval4 - 1);
      sp.sigIntervalMask = sigInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_den1 = 0;
      sp.ringCap_den1 = cap_den1;
      sp.ring_den1_inReal = capRing_den1_inReal;
      sp.ringPos_den2 = 0;
      sp.ringCap_den2 = cap_den2;
      sp.ring_den2_inReal = capRing_den2_inReal;
      sp.ringPos_den3 = 0;
      sp.ringCap_den3 = cap_den3;
      sp.ring_den3_inReal = capRing_den3_inReal;
      sp.ringPos_den4 = 0;
      sp.ringCap_den4 = cap_den4;
      sp.ring_den4_inReal = capRing_den4_inReal;
      sp.cb_ring1 = ring1;
      sp.cb_ring2 = ring2;
      sp.cb_ring3 = ring3;
      sp.cb_ring4 = ring4;
      sp.cb_sigRing = sigRing;
      sp.cur_outKST = outKST[(outNBElement.value - 1) * outStride];
      sp.cur_outKSTSignal = outKSTSignal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* kstOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   KstStream kstOpenAndFillInternal( double inReal[], int startIdx, int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod, MInteger outBegIdx, MInteger outNBElement, double outKST[], double outKSTSignal[] )
   {
      KstStream sp = new KstStream();
      RetCode retCode = kstOpenImpl(sp, inReal, startIdx, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("KST openAndFill", inReal.length, startIdx, kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod));
      }
      throw streamFailure("KST openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind kstOpen (composition seam). */
   KstStream kstOpenInternal( double inReal[], int startIdx, int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod )
   {
      KstStream sp = new KstStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outKST = new double[1];
      double[] sink_outKSTSignal = new double[1];
      RetCode retCode = kstOpenImpl(sp, inReal, startIdx, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, sink_outKST, sink_outKSTSignal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("KST open", inReal.length, startIdx, kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod));
      }
      throw streamFailure("KST open", retCode);
   }
   /**
    * Open a live KST stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#kst} at that bar.
    * <p>The history must hold at least {@code kstLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public KstStream kstOpen( double inReal[], int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod )
   {
      requireArgument("KST open", "inReal", inReal);
      requireHistory("KST open", inReal.length);
      return kstOpenInternal(inReal, 0, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
   }
   /**
    * {@link Core#kstOpen} that also fills the output array(s) bit-identically
    * to {@link Core#kst} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link KstStream#outRange()}.
    */
   public KstStream kstOpenAndFill( double inReal[], int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod, double outKST[], double outKSTSignal[] )
   {
      requireArgument("KST openAndFill", "inReal", inReal);
      requireHistory("KST openAndFill", inReal.length);
      int guardOutLen = openFillCount("KST openAndFill", inReal.length, kstLookback(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod));
      requireLength("KST openAndFill", "outKST", outKST, guardOutLen);
      requireLength("KST openAndFill", "outKSTSignal", outKSTSignal, guardOutLen);
      if( outKST == inReal || outKST == outKSTSignal || outKSTSignal == inReal ) {
         throw streamFailure("KST openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return kstOpenAndFillInternal(inReal, 0, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal);
   }
