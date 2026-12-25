/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  112400 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  071026 MF,CC Fix #107. Guard the Fast-K division with TA_IS_ZERO, not an
 *               exact `diff != 0.0`, so a machine-flat window yields 0 instead
 *               of dividing a sub-epsilon residue into [0,100] noise (STOCHRSI).
 *  072026 MF,CC Fix #130. Never elect outSlowD as the K scratch buffer: %D's
 *               in-place ma() destroyed the smoothed K before the final copy.
 *  082326 MF,CC Fix #253. Scale that guard to the window's own extremes: the
 *               fixed band zeroed the whole output for any instrument quoted
 *               small enough to fall under it.
 *  082726 MF,CC Fix #269. Answer a rejected %D ma() before the copy, not after:
 *               the stale *outNBElement overran outSlowK by lookbackDSlow.
 *  090626 MF,CC Fix #390. Divide by the range, scale after: the hoisted
 *               `(highest-lowest)/100.0` underflowed to 0.0 on a denormal
 *               range that the guard still called "not flat".
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120926 MF,CC #691. Block-scan the batch Fast-K window extremes (Van Herk /
 *               Gil-Werman); the stream, and the Go and TS batch, keep the
 *               rescan as stoch_ALT1.
 *  122426 MF,CC #763. A flat window answers the neutral 50, not 0.
 */

   /**
    * Number of leading input bars {@link Core#stoch} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInFastK_Period Lookback window for the raw %K high-low range
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_Period Smoothing period turning FastK into SlowK
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_MAType MA type used to smooth into SlowK (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowD_Period Smoothing period for the SlowD signal line
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowD_MAType MA type used for the SlowD line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int stochLookback( int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType )
   {
      if( optInSlowK_MAType == null ) {
         return -1;
      }
      if( optInSlowD_MAType == null ) {
         return -1;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return -1;
      }
      if( optInSlowK_Period == Integer.MIN_VALUE ) {
         optInSlowK_Period = 3;
      } else if( optInSlowK_Period < 1 || optInSlowK_Period > 10000 ) {
         return -1;
      }
      if( optInSlowK_MAType == MAType.DEFAULT ) {
         optInSlowK_MAType = MAType.SMA;
      }
      if( optInSlowD_Period == Integer.MIN_VALUE ) {
         optInSlowD_Period = 3;
      } else if( optInSlowD_Period < 1 || optInSlowD_Period > 10000 ) {
         return -1;
      }
      if( optInSlowD_MAType == MAType.DEFAULT ) {
         optInSlowD_MAType = MAType.SMA;
      }
      int retValue;
      /* Account for the initial data needed for Fast-K. */
      retValue = optInFastK_Period - 1;
      /* Add the smoothing being done for %K slow */
      retValue += maLookback(optInSlowK_Period, optInSlowK_MAType);
      /* Add the smoothing being done for %D slow. */
      retValue += maLookback(optInSlowD_Period, optInSlowD_MAType);
      return retValue ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#stoch}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInFastK_Period Lookback window for the raw %K high-low range
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_Period Smoothing period turning FastK into SlowK
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_MAType MA type used to smooth into SlowK (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowD_Period Smoothing period for the SlowD signal line
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowD_MAType MA type used for the SlowD line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int stochDisplayShift( int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType, int outputIdx )
   {
      if( stochLookback( optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 2 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode stochImpl( int startIdx,
                      int endIdx,
                      double inHigh[],
                      double inLow[],
                      double inClose[],
                      int optInFastK_Period,
                      int optInSlowK_Period,
                      MAType optInSlowK_MAType,
                      int optInSlowD_Period,
                      MAType optInSlowD_MAType,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outSlowK[],
                      double outSlowD[] )
   {
      double[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      double[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      double[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      double[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      RetCode retCode;
      double lowest;
      double highest;
      double tmp;
      double[] tempBuffer;
      int outIdx;
      int lookbackTotal;
      int lookbackK;
      int lookbackKSlow;
      int lookbackDSlow;
      int trailingIdx;
      int today;
      int i;
      int slowKIdx;
      int bufferIsAllocated;
      int blockStart;
      int nAvail;
      int m;
      int blockNext;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowK_Period == Integer.MIN_VALUE ) {
         optInSlowK_Period = 3;
      } else if( optInSlowK_Period < 1 || optInSlowK_Period > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowK_MAType == MAType.DEFAULT ) {
         optInSlowK_MAType = MAType.SMA;
      }
      if( optInSlowD_Period == Integer.MIN_VALUE ) {
         optInSlowD_Period = 3;
      } else if( optInSlowD_Period < 1 || optInSlowD_Period > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowD_MAType == MAType.DEFAULT ) {
         optInSlowD_MAType = MAType.SMA;
      }
      if( outSlowK == outSlowD ) {
         return RetCode.BAD_PARAM ;
      }
      /* With stochastic, there is a total of 4 different lines that
       * are defined: FASTK, FASTD, SLOWK and SLOWD.
       *
       * The D is the signal line usually drawn over its
       * corresponding K function.
       *
       *                    (Today's Close - LowestLow)
       *  FASTK(Kperiod) =  --------------------------- * 100
       *                     (HighestHigh - LowestLow)
       *
       *  FASTD(FastDperiod, MA type) = MA Smoothed FASTK over FastDperiod
       *
       *  SLOWK(SlowKperiod, MA type) = MA Smoothed FASTK over SlowKperiod
       *
       *  SLOWD(SlowDperiod, MA Type) = MA Smoothed SLOWK over SlowDperiod
       *
       * The HighestHigh and LowestLow are the extreme values among the
       * last 'Kperiod'.
       *
       * SLOWK and FASTD are equivalent when using the same period.
       *
       * The following shows how these four lines are made available in TA-LIB:
       *
       *  TA_STOCH  : Returns the SLOWK and SLOWD
       *  TA_STOCHF : Returns the FASTK and FASTD
       *
       * The TA_STOCH function correspond to the more widely implemented version
       * found in many software/charting package. The TA_STOCHF is more rarely
       * used because its higher volatility cause often whipsaws.
       */
      /* Identify the lookback needed. */
      lookbackK = optInFastK_Period - 1;
      lookbackKSlow = maLookback(optInSlowK_Period, optInSlowK_MAType);
      lookbackDSlow = maLookback(optInSlowD_Period, optInSlowD_MAType);
      lookbackTotal = lookbackK + lookbackDSlow + lookbackKSlow;
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         /* Succeed... but no data in the output. */
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Do the K calculation:
       *
       *    Kt = 100 x ((Ct-Lt)/(Ht-Lt))
       *
       * Kt is today stochastic
       * Ct is today closing price.
       * Lt is the lowest price of the last K Period (including today)
       * Ht is the highest price of the last K Period (including today)
       */
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows the input and
       * output to be the same buffer.
       */
      outIdx = 0;
      /* Calculate just enough K for ending up with the caller
       * requested range. (The range of k must consider all
       * the lookback involve with the smoothing).
       */
      /* The first-bar seed: Fast-K starts on its first bar, so Slow-K seeds
       * there; %D seeds on the first Slow-K the call uses, as by default. A type
       * with no stage reads only its own window, so its values do not move.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         slowKIdx = startIdx - lookbackDSlow - lookbackK;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         slowKIdx = 0;
      }
      today = trailingIdx + lookbackK;
      if( keyable(inHigh, this.emaVariation == EMAVariation.FIRST_BAR_SEED ? 0 : startIdx - stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType), endIdx) && keyable(inLow, this.emaVariation == EMAVariation.FIRST_BAR_SEED ? 0 : startIdx - stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType), endIdx) ) {
         return stochKeyedImpl(startIdx, endIdx, inHigh, inLow, inClose, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
      }
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new double[optInFastK_Period];
      maxIdx_sufHighest = (optInFastK_Period)-1;
      sufHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new double[optInFastK_Period];
      maxIdx_preHighest = (optInFastK_Period)-1;
      preHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new double[optInFastK_Period];
      maxIdx_sufLowest = (optInFastK_Period)-1;
      sufLowest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new double[optInFastK_Period];
      maxIdx_preLowest = (optInFastK_Period)-1;
      preLowest_Idx = 0;
      /* Allocate a temporary buffer large enough to
       * store the K.
       *
       * When outSlowK aliases a price input the caller buffer doubles as the
       * scratch, saving one allocation. That is safe because the K of bar b is
       * stored at an index no higher than b-lookbackK, below every bar the block
       * scan reads afterwards: a round's prefix pass copies its bars into
       * scratch before any of them is written, and the next round starts at the
       * next block. The final memmove is overlap-safe. outSlowD must NOT be
       * elected: the %D ma() below would then run in place over the smoothed K
       * that the memmove into outSlowK still needs (issue #130).
       */
      bufferIsAllocated = 0;
      if( outSlowK == inHigh || outSlowK == inLow || outSlowK == inClose ) {
         tempBuffer = outSlowK;
      } else {
         bufferIsAllocated = 1;
         tempBuffer = new double[(int)((endIdx - today + 1) * 1)];
      }
      /* Van Herk / Gil-Werman block scan: one backward pass builds the older
       * block's suffix extrema, one forward pass the newer block's prefix
       * extrema, and a third combines them into the K of every bar whose window
       * spans the boundary. The extremes take no data-dependent branch, and the
       * work per bar does not grow with the period.
       *
       * A whole block at a time cannot be a per-bar automaton, so the streaming
       * tier runs stoch_ALT1 below.
       */
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         /* Keep the incumbent on a tie, in all three passes: that is what lets
          * each select compile to a single min/max instruction.
          */
         i = blockStart + optInFastK_Period - 1;
         highest = inHigh[i];
         lowest = inLow[i];
         sufHighest[optInFastK_Period - 1] = highest;
         sufLowest[optInFastK_Period - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = inHigh[i];
            if( tmp > highest ) {
               highest = tmp;
            }
            tmp = inLow[i];
            if( tmp < lowest ) {
               lowest = tmp;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         /* Divide by the range itself and scale after: the guard has to test the
          * very expression the division uses, or a scaling step can carry a
          * guarded-non-zero into a zero divisor.
          *
          * The band is the range against ITS OWN two extremes, not a fixed
          * constant: the range carries the quote unit, so a constant answers
          * "flat" for every window of an instrument quoted below it (issue #253).
          * It absorbs the machine-flat window an exact test would divide into
          * [0,100] noise (issue #107 / STOCHRSI).
          */
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempBuffer[outIdx++] = (inClose[today] - lowest) / (highest - lowest) * 100.0;
         } else {
            tempBuffer[outIdx++] = 50.0;
         }
         today += 1;
         if( today <= endIdx ) {
            /* Prefix extrema of the next block, clamped to what remains. */
            blockNext = blockStart + optInFastK_Period;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInFastK_Period - 1 ) {
               nAvail = optInFastK_Period - 1;
            }
            highest = inHigh[blockNext];
            lowest = inLow[blockNext];
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = inHigh[blockNext + i];
               if( tmp > highest ) {
                  highest = tmp;
               }
               tmp = inLow[blockNext + i];
               if( tmp < lowest ) {
                  lowest = tmp;
               }
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            /* The bar emitted for offset m is today+m-1. */
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               if( preHighest[m - 1] > highest ) {
                  highest = preHighest[m - 1];
               }
               lowest = sufLowest[m];
               if( preLowest[m - 1] < lowest ) {
                  lowest = preLowest[m - 1];
               }
               if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
                  tempBuffer[outIdx++] = (inClose[today + m - 1] - lowest) / (highest - lowest) * 100.0;
               } else {
                  tempBuffer[outIdx++] = 50.0;
               }
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInFastK_Period;
      }
      /* Un-smoothed K calculation completed. This K calculation is not returned
       * to the caller. It is always smoothed and then return.
       * Some documentation will refer to the smoothed version as being
       * "K-Slow", but often this end up to be shorten to "K".
       */
      OutRange _xr0 = ma(slowKIdx, outIdx - 1, tempBuffer, optInSlowK_Period, optInSlowK_MAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         /* Something wrong happen? No further data? */
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      /* Calculate the %D which is simply a moving average of
       * the already smoothed %K.
       */
      OutRange _xr1 = ma(0, outNBElement.value - 1, tempBuffer, optInSlowD_Period, optInSlowD_MAType, outSlowD);
      outBegIdx.value = _xr1.begIdx();
      outNBElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      /* Copy tempBuffer into the caller buffer.
       * (Calculation could not be done directly in the
       *  caller buffer because more input data then the
       *  requested range was needed for doing %D).
       */
      /* memmove, not memcpy: tempBuffer aliases outSlowK when the caller buffer is
       * reused as scratch, so source and destination overlap (issue #94).
       */
      System.arraycopy(tempBuffer, lookbackDSlow, outSlowK, 0, outNBElement.value * 1);
      /* Note: Keep the outBegIdx relative to the
       *       caller input before returning.
       */
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /* Exact only where keyable() held for every scanned input over [startIdx - lookback, endIdx], from bar 0 under the first-bar seed. */
   RetCode stochKeyedImpl( int startIdx,
                           int endIdx,
                           double inHigh[],
                           double inLow[],
                           double inClose[],
                           int optInFastK_Period,
                           int optInSlowK_Period,
                           MAType optInSlowK_MAType,
                           int optInSlowD_Period,
                           MAType optInSlowD_MAType,
                           MInteger outBegIdx,
                           MInteger outNBElement,
                           double outSlowK[],
                           double outSlowD[] )
   {
      long[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      long[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      long[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      long[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      RetCode retCode;
      long lowest;
      long highest;
      long tmp;
      double[] tempBuffer;
      int outIdx;
      int lookbackTotal;
      int lookbackK;
      int lookbackKSlow;
      int lookbackDSlow;
      int trailingIdx;
      int today;
      int i;
      int slowKIdx;
      int bufferIsAllocated;
      int blockStart;
      int nAvail;
      int m;
      int blockNext;
      lookbackK = optInFastK_Period - 1;
      lookbackKSlow = maLookback(optInSlowK_Period, optInSlowK_MAType);
      lookbackDSlow = maLookback(optInSlowD_Period, optInSlowD_MAType);
      lookbackTotal = lookbackK + lookbackDSlow + lookbackKSlow;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         slowKIdx = startIdx - lookbackDSlow - lookbackK;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         slowKIdx = 0;
      }
      today = trailingIdx + lookbackK;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new long[optInFastK_Period];
      maxIdx_sufHighest = (optInFastK_Period)-1;
      sufHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new long[optInFastK_Period];
      maxIdx_preHighest = (optInFastK_Period)-1;
      preHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new long[optInFastK_Period];
      maxIdx_sufLowest = (optInFastK_Period)-1;
      sufLowest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new long[optInFastK_Period];
      maxIdx_preLowest = (optInFastK_Period)-1;
      preLowest_Idx = 0;
      bufferIsAllocated = 0;
      if( outSlowK == inHigh || outSlowK == inLow || outSlowK == inClose ) {
         tempBuffer = outSlowK;
      } else {
         bufferIsAllocated = 1;
         tempBuffer = new double[(int)((endIdx - today + 1) * 1)];
      }
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         i = blockStart + optInFastK_Period - 1;
         highest = Double.doubleToRawLongBits(inHigh[i]);
         lowest = Double.doubleToRawLongBits(inLow[i]);
         sufHighest[optInFastK_Period - 1] = highest;
         sufLowest[optInFastK_Period - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = Double.doubleToRawLongBits(inHigh[i]);
            highest = keyMax(highest, tmp);
            tmp = Double.doubleToRawLongBits(inLow[i]);
            lowest = keyMin(lowest, tmp);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
            tempBuffer[outIdx++] = (inClose[today] - Double.longBitsToDouble(lowest)) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * 100.0;
         } else {
            tempBuffer[outIdx++] = 50.0;
         }
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInFastK_Period;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInFastK_Period - 1 ) {
               nAvail = optInFastK_Period - 1;
            }
            highest = Double.doubleToRawLongBits(inHigh[blockNext]);
            lowest = Double.doubleToRawLongBits(inLow[blockNext]);
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = Double.doubleToRawLongBits(inHigh[blockNext + i]);
               highest = keyMax(highest, tmp);
               tmp = Double.doubleToRawLongBits(inLow[blockNext + i]);
               lowest = keyMin(lowest, tmp);
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               highest = keyMax(highest, preHighest[m - 1]);
               lowest = sufLowest[m];
               lowest = keyMin(lowest, preLowest[m - 1]);
               if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
                  tempBuffer[outIdx++] = (inClose[today + m - 1] - Double.longBitsToDouble(lowest)) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * 100.0;
               } else {
                  tempBuffer[outIdx++] = 50.0;
               }
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInFastK_Period;
      }
      OutRange _xr0 = ma(slowKIdx, outIdx - 1, tempBuffer, optInSlowK_Period, optInSlowK_MAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      OutRange _xr1 = ma(0, outNBElement.value - 1, tempBuffer, optInSlowD_Period, optInSlowD_MAType, outSlowD);
      outBegIdx.value = _xr1.begIdx();
      outNBElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      System.arraycopy(tempBuffer, lookbackDSlow, outSlowK, 0, outNBElement.value * 1);
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode stochImpl( int startIdx,
                      int endIdx,
                      float inHigh[],
                      float inLow[],
                      float inClose[],
                      int optInFastK_Period,
                      int optInSlowK_Period,
                      MAType optInSlowK_MAType,
                      int optInSlowD_Period,
                      MAType optInSlowD_MAType,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outSlowK[],
                      double outSlowD[] )
   {
      double[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      double[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      double[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      double[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      RetCode retCode;
      double lowest;
      double highest;
      double tmp;
      double[] tempBuffer;
      int outIdx;
      int lookbackTotal;
      int lookbackK;
      int lookbackKSlow;
      int lookbackDSlow;
      int trailingIdx;
      int today;
      int i;
      int slowKIdx;
      int bufferIsAllocated;
      int blockStart;
      int nAvail;
      int m;
      int blockNext;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowK_Period == Integer.MIN_VALUE ) {
         optInSlowK_Period = 3;
      } else if( optInSlowK_Period < 1 || optInSlowK_Period > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowK_MAType == MAType.DEFAULT ) {
         optInSlowK_MAType = MAType.SMA;
      }
      if( optInSlowD_Period == Integer.MIN_VALUE ) {
         optInSlowD_Period = 3;
      } else if( optInSlowD_Period < 1 || optInSlowD_Period > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowD_MAType == MAType.DEFAULT ) {
         optInSlowD_MAType = MAType.SMA;
      }
      if( outSlowK == outSlowD ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackK = optInFastK_Period - 1;
      lookbackKSlow = maLookback(optInSlowK_Period, optInSlowK_MAType);
      lookbackDSlow = maLookback(optInSlowD_Period, optInSlowD_MAType);
      lookbackTotal = lookbackK + lookbackDSlow + lookbackKSlow;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         slowKIdx = startIdx - lookbackDSlow - lookbackK;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         slowKIdx = 0;
      }
      today = trailingIdx + lookbackK;
      if( keyable(inHigh, this.emaVariation == EMAVariation.FIRST_BAR_SEED ? 0 : startIdx - stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType), endIdx) && keyable(inLow, this.emaVariation == EMAVariation.FIRST_BAR_SEED ? 0 : startIdx - stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType), endIdx) ) {
         return stochKeyedImpl(startIdx, endIdx, inHigh, inLow, inClose, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
      }
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new double[optInFastK_Period];
      maxIdx_sufHighest = (optInFastK_Period)-1;
      sufHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new double[optInFastK_Period];
      maxIdx_preHighest = (optInFastK_Period)-1;
      preHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new double[optInFastK_Period];
      maxIdx_sufLowest = (optInFastK_Period)-1;
      sufLowest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new double[optInFastK_Period];
      maxIdx_preLowest = (optInFastK_Period)-1;
      preLowest_Idx = 0;
      bufferIsAllocated = 0;
      if( false || false || false ) {
         tempBuffer = outSlowK;
      } else {
         bufferIsAllocated = 1;
         tempBuffer = new double[(int)((endIdx - today + 1) * 1)];
      }
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         i = blockStart + optInFastK_Period - 1;
         highest = (double)inHigh[i];
         lowest = (double)inLow[i];
         sufHighest[optInFastK_Period - 1] = highest;
         sufLowest[optInFastK_Period - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = (double)inHigh[i];
            if( tmp > highest ) {
               highest = tmp;
            }
            tmp = (double)inLow[i];
            if( tmp < lowest ) {
               lowest = tmp;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempBuffer[outIdx++] = ((double)inClose[today] - lowest) / (highest - lowest) * 100.0;
         } else {
            tempBuffer[outIdx++] = 50.0;
         }
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInFastK_Period;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInFastK_Period - 1 ) {
               nAvail = optInFastK_Period - 1;
            }
            highest = (double)inHigh[blockNext];
            lowest = (double)inLow[blockNext];
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = (double)inHigh[blockNext + i];
               if( tmp > highest ) {
                  highest = tmp;
               }
               tmp = (double)inLow[blockNext + i];
               if( tmp < lowest ) {
                  lowest = tmp;
               }
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               if( preHighest[m - 1] > highest ) {
                  highest = preHighest[m - 1];
               }
               lowest = sufLowest[m];
               if( preLowest[m - 1] < lowest ) {
                  lowest = preLowest[m - 1];
               }
               if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
                  tempBuffer[outIdx++] = ((double)inClose[today + m - 1] - lowest) / (highest - lowest) * 100.0;
               } else {
                  tempBuffer[outIdx++] = 50.0;
               }
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInFastK_Period;
      }
      OutRange _xr0 = ma(slowKIdx, outIdx - 1, tempBuffer, optInSlowK_Period, optInSlowK_MAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      OutRange _xr1 = ma(0, outNBElement.value - 1, tempBuffer, optInSlowD_Period, optInSlowD_MAType, outSlowD);
      outBegIdx.value = _xr1.begIdx();
      outNBElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      System.arraycopy(tempBuffer, lookbackDSlow, outSlowK, 0, outNBElement.value * 1);
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /* Exact only where keyable() held for every scanned input over [startIdx - lookback, endIdx], from bar 0 under the first-bar seed. */
   RetCode stochKeyedImpl( int startIdx,
                           int endIdx,
                           float inHigh[],
                           float inLow[],
                           float inClose[],
                           int optInFastK_Period,
                           int optInSlowK_Period,
                           MAType optInSlowK_MAType,
                           int optInSlowD_Period,
                           MAType optInSlowD_MAType,
                           MInteger outBegIdx,
                           MInteger outNBElement,
                           double outSlowK[],
                           double outSlowD[] )
   {
      long[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      long[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      long[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      long[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      RetCode retCode;
      long lowest;
      long highest;
      long tmp;
      double[] tempBuffer;
      int outIdx;
      int lookbackTotal;
      int lookbackK;
      int lookbackKSlow;
      int lookbackDSlow;
      int trailingIdx;
      int today;
      int i;
      int slowKIdx;
      int bufferIsAllocated;
      int blockStart;
      int nAvail;
      int m;
      int blockNext;
      lookbackK = optInFastK_Period - 1;
      lookbackKSlow = maLookback(optInSlowK_Period, optInSlowK_MAType);
      lookbackDSlow = maLookback(optInSlowD_Period, optInSlowD_MAType);
      lookbackTotal = lookbackK + lookbackDSlow + lookbackKSlow;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         slowKIdx = startIdx - lookbackDSlow - lookbackK;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         slowKIdx = 0;
      }
      today = trailingIdx + lookbackK;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new long[optInFastK_Period];
      maxIdx_sufHighest = (optInFastK_Period)-1;
      sufHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new long[optInFastK_Period];
      maxIdx_preHighest = (optInFastK_Period)-1;
      preHighest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new long[optInFastK_Period];
      maxIdx_sufLowest = (optInFastK_Period)-1;
      sufLowest_Idx = 0;
      if( optInFastK_Period < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new long[optInFastK_Period];
      maxIdx_preLowest = (optInFastK_Period)-1;
      preLowest_Idx = 0;
      bufferIsAllocated = 0;
      if( false || false || false ) {
         tempBuffer = outSlowK;
      } else {
         bufferIsAllocated = 1;
         tempBuffer = new double[(int)((endIdx - today + 1) * 1)];
      }
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         i = blockStart + optInFastK_Period - 1;
         highest = Double.doubleToRawLongBits((double)inHigh[i]);
         lowest = Double.doubleToRawLongBits((double)inLow[i]);
         sufHighest[optInFastK_Period - 1] = highest;
         sufLowest[optInFastK_Period - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = Double.doubleToRawLongBits((double)inHigh[i]);
            highest = keyMax(highest, tmp);
            tmp = Double.doubleToRawLongBits((double)inLow[i]);
            lowest = keyMin(lowest, tmp);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
            tempBuffer[outIdx++] = ((double)inClose[today] - Double.longBitsToDouble(lowest)) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * 100.0;
         } else {
            tempBuffer[outIdx++] = 50.0;
         }
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInFastK_Period;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInFastK_Period - 1 ) {
               nAvail = optInFastK_Period - 1;
            }
            highest = Double.doubleToRawLongBits((double)inHigh[blockNext]);
            lowest = Double.doubleToRawLongBits((double)inLow[blockNext]);
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = Double.doubleToRawLongBits((double)inHigh[blockNext + i]);
               highest = keyMax(highest, tmp);
               tmp = Double.doubleToRawLongBits((double)inLow[blockNext + i]);
               lowest = keyMin(lowest, tmp);
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               highest = keyMax(highest, preHighest[m - 1]);
               lowest = sufLowest[m];
               lowest = keyMin(lowest, preLowest[m - 1]);
               if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
                  tempBuffer[outIdx++] = ((double)inClose[today + m - 1] - Double.longBitsToDouble(lowest)) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * 100.0;
               } else {
                  tempBuffer[outIdx++] = 50.0;
               }
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInFastK_Period;
      }
      OutRange _xr0 = ma(slowKIdx, outIdx - 1, tempBuffer, optInSlowK_Period, optInSlowK_MAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return retCode ;
      }
      OutRange _xr1 = ma(0, outNBElement.value - 1, tempBuffer, optInSlowD_Period, optInSlowD_MAType, outSlowD);
      outBegIdx.value = _xr1.begIdx();
      outNBElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      System.arraycopy(tempBuffer, lookbackDSlow, outSlowK, 0, outNBElement.value * 1);
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Slow Stochastic oscillator: locates the close within the high-low range
    * over a lookback period, then double-smooths it. Returns the Slow-%K and
    * Slow-%D lines. SlowK/SlowD &gt; 80 overbought, &lt; 20 oversold; %K
    * crossing %D signals momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/stoch">ta-lib.org/functions/stoch</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>When the high-low range over the window is zero, the raw stochastic is 0/0 and takes the neutral 50. Up to 0.8.4 it was 0, which was wrongly read as oversold.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#stochLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInFastK_Period Lookback window for the raw %K high-low range
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_Period Smoothing period turning FastK into SlowK
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_MAType MA type used to smooth into SlowK (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowD_Period Smoothing period for the SlowD signal line
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowD_MAType MA type used for the SlowD line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outSlowK Raw FastK smoothed by SlowK_Period MA. Must hold at least
    *        {@code endIdx - max(startIdx, stochLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outSlowD Signal line: SlowK smoothed by SlowD_Period MA. Must hold
    *        at least {@code endIdx - max(startIdx, stochLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#stochf
    * @see Core#stochrsi
    * @see Core#ma
    */
   public OutRange stoch( int startIdx,
                          int endIdx,
                          double inHigh[],
                          double inLow[],
                          double inClose[],
                          int optInFastK_Period,
                          int optInSlowK_Period,
                          MAType optInSlowK_MAType,
                          int optInSlowD_Period,
                          MAType optInSlowD_MAType,
                          double outSlowK[],
                          double outSlowD[] )
   {
      requireIndexRange("STOCH", startIdx, endIdx);
      requireArgument("STOCH", "optInSlowK_MAType", optInSlowK_MAType);
      requireArgument("STOCH", "optInSlowD_MAType", optInSlowD_MAType);
      int guardStart = clampedStart("STOCH", startIdx, stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("STOCH", "inHigh", inHigh, guardInLen);
      requireLength("STOCH", "inLow", inLow, guardInLen);
      requireLength("STOCH", "inClose", inClose, guardInLen);
      requireLength("STOCH", "outSlowK", outSlowK, guardOutLen);
      requireLength("STOCH", "outSlowD", outSlowD, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = stochImpl(startIdx, endIdx, inHigh, inLow, inClose, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("STOCH", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Slow Stochastic oscillator: locates the close within the high-low range
    * over a lookback period, then double-smooths it. Returns the Slow-%K and
    * Slow-%D lines. SlowK/SlowD &gt; 80 overbought, &lt; 20 oversold; %K
    * crossing %D signals momentum shifts.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/stoch">ta-lib.org/functions/stoch</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>When the high-low range over the window is zero, the raw stochastic is 0/0 and takes the neutral 50. Up to 0.8.4 it was 0, which was wrongly read as oversold.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#stochLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInFastK_Period Lookback window for the raw %K high-low range
    *        (default 5; range 1..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_Period Smoothing period turning FastK into SlowK
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowK_MAType MA type used to smooth into SlowK (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param optInSlowD_Period Smoothing period for the SlowD signal line
    *        (default 3; range 1..10000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param optInSlowD_MAType MA type used for the SlowD line (default 0 = SMA;
    *        values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outSlowK Raw FastK smoothed by SlowK_Period MA. Must hold at least
    *        {@code endIdx - max(startIdx, stochLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outSlowD Signal line: SlowK smoothed by SlowD_Period MA. Must hold
    *        at least {@code endIdx - max(startIdx, stochLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#stochf
    * @see Core#stochrsi
    * @see Core#ma
    */
   public OutRange stoch( int startIdx,
                          int endIdx,
                          float inHigh[],
                          float inLow[],
                          float inClose[],
                          int optInFastK_Period,
                          int optInSlowK_Period,
                          MAType optInSlowK_MAType,
                          int optInSlowD_Period,
                          MAType optInSlowD_MAType,
                          double outSlowK[],
                          double outSlowD[] )
   {
      requireIndexRange("STOCH", startIdx, endIdx);
      requireArgument("STOCH", "optInSlowK_MAType", optInSlowK_MAType);
      requireArgument("STOCH", "optInSlowD_MAType", optInSlowD_MAType);
      int guardStart = clampedStart("STOCH", startIdx, stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("STOCH", "inHigh", inHigh, guardInLen);
      requireLength("STOCH", "inLow", inLow, guardInLen);
      requireLength("STOCH", "inClose", inClose, guardInLen);
      requireLength("STOCH", "outSlowK", outSlowK, guardOutLen);
      requireLength("STOCH", "outSlowD", outSlowD, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = stochImpl(startIdx, endIdx, inHigh, inLow, inClose, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("STOCH", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using stoch_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live STOCH stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#stoch} over the same series.
    * Open with {@link Core#stochOpen}; there is no close — the handle is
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
   public static final class StochStream {
      private Core core;
      private int optInFastK_Period;
      private int optInSlowK_Period;
      private MAType optInSlowK_MAType;
      private int optInSlowD_Period;
      private MAType optInSlowD_MAType;
      private double lowest;
      private double highest;
      private int lowestIdx;
      private int highestIdx;
      private int trailingIdx;
      private int i;
      private int today;
      private int xMask;
      private double[] x_inHigh;
      private double[] x_inLow;
      private double[] x_inClose;
      private double cur_outSlowK;
      private double cur_outSlowD;
      private MaStream sub0;
      private MaStream sub1;
      private int outRangeBegIdx;
      private int outRangeCount;

      private StochStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#stoch} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(StochOut)} keeps answering the previous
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
            throw failure("STOCH advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private StochStream( StochStream other ) {
         this.core = other.core;
         this.optInFastK_Period = other.optInFastK_Period;
         this.optInSlowK_Period = other.optInSlowK_Period;
         this.optInSlowK_MAType = other.optInSlowK_MAType;
         this.optInSlowD_Period = other.optInSlowD_Period;
         this.optInSlowD_MAType = other.optInSlowD_MAType;
         this.lowest = other.lowest;
         this.highest = other.highest;
         this.lowestIdx = other.lowestIdx;
         this.highestIdx = other.highestIdx;
         this.trailingIdx = other.trailingIdx;
         this.i = other.i;
         this.today = other.today;
         this.xMask = other.xMask;
         this.x_inHigh = other.x_inHigh.clone();
         this.x_inLow = other.x_inLow.clone();
         this.x_inClose = other.x_inClose.clone();
         this.cur_outSlowK = other.cur_outSlowK;
         this.cur_outSlowD = other.cur_outSlowD;
         this.sub0 = new MaStream(other.sub0);
         this.sub1 = new MaStream(other.sub1);
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(StochOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, double inClose, StochOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("STOCH update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("STOCH update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("STOCH update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         core.stochStepImpl(this, inHigh, inLow, inClose);
         this.outRangeCount++;
         out.slowK = this.cur_outSlowK;
         out.slowD = this.cur_outSlowD;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, double inClose, StochOut out ) {
         requireArgument("STOCH peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("STOCH peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         StochStream sp = this;
         double cur_tempBuffer = 0.0;
         double cur_outSlowD = 0.0;
         double cur_outSlowK = 0.0;
         double tmp;
         double highest = sp.highest;
         int highestIdx = sp.highestIdx;
         int i;
         double lowest = sp.lowest;
         int lowestIdx = sp.lowestIdx;
         int pkSlot0;
         double pkVal0;
         double pkVal1;
         double pkVal2;
         pkSlot0 = sp.today & sp.xMask;
         pkVal0 = inHigh;
         pkVal1 = inLow;
         pkVal2 = inClose;
         /* Set the lowest low */
         tmp = ((sp.today & sp.xMask) != pkSlot0) ? sp.x_inLow[sp.today & sp.xMask] : pkVal1;
         if( lowestIdx < sp.trailingIdx ) {
            lowestIdx = sp.trailingIdx;
            lowest = ((lowestIdx & sp.xMask) != pkSlot0) ? sp.x_inLow[lowestIdx & sp.xMask] : pkVal1;
            i = lowestIdx;
            while( ++i <= sp.today ) {
               tmp = ((i & sp.xMask) != pkSlot0) ? sp.x_inLow[i & sp.xMask] : pkVal1;
               if( tmp < lowest ) {
                  lowestIdx = i;
                  lowest = tmp;
               }
            }
         } else if( tmp <= lowest ) {
            lowest = tmp;
         }
         /* Set the highest high */
         tmp = ((sp.today & sp.xMask) != pkSlot0) ? sp.x_inHigh[sp.today & sp.xMask] : pkVal0;
         if( highestIdx < sp.trailingIdx ) {
            highestIdx = sp.trailingIdx;
            highest = ((highestIdx & sp.xMask) != pkSlot0) ? sp.x_inHigh[highestIdx & sp.xMask] : pkVal0;
            i = highestIdx;
            while( ++i <= sp.today ) {
               tmp = ((i & sp.xMask) != pkSlot0) ? sp.x_inHigh[i & sp.xMask] : pkVal0;
               if( tmp > highest ) {
                  highestIdx = i;
                  highest = tmp;
               }
            }
         } else if( tmp >= highest ) {
            highest = tmp;
         }
         /* Divide by the range itself and scale after: the guard has to test the
          * very expression the division uses, or a scaling step can carry a
          * guarded-non-zero into a zero divisor.
          *
          * The band is the range against ITS OWN two extremes, not a fixed
          * constant: the range carries the quote unit, so a constant answers
          * "flat" for every window of an instrument quoted below it (issue #253).
          * It absorbs the machine-flat window an exact test would divide into
          * [0,100] noise (issue #107 / STOCHRSI).
          */
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            cur_tempBuffer = ((((sp.today & sp.xMask) != pkSlot0) ? sp.x_inClose[sp.today & sp.xMask] : pkVal2) - lowest) / (highest - lowest) * 100.0;
         } else {
            cur_tempBuffer = 50.0;
         }
         /* Pipeline the new bar through the sub-streams (batch tail order). */
         cur_tempBuffer = sp.sub0.peek(cur_tempBuffer);
         cur_outSlowD = sp.sub1.peek(cur_tempBuffer);
         cur_outSlowK = cur_tempBuffer;
         out.slowK = cur_outSlowK;
         out.slowD = cur_outSlowD;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( StochOut out ) {
         requireArgument("STOCH value", "out", out);
         out.slowK = this.cur_outSlowK;
         out.slowD = this.cur_outSlowD;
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
      public StochStream clone() {
         return new StochStream(this);
      }
   }

   /**
    * The outputs of one STOCH bar, written by the stream into an object the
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
   public static final class StochOut {
      /** Raw FastK smoothed by SlowK_Period MA. */
      public double slowK;
      /** Signal line: SlowK smoothed by SlowD_Period MA. */
      public double slowD;
   }
   private void stochStepImpl( StochStream sp, double inHigh, double inLow, double inClose )
   {
      double tmp = 0.0;
      double cur_tempBuffer = 0.0;
      double cur_outSlowD = 0.0;
      sp.x_inHigh[sp.today & sp.xMask] = inHigh;
      sp.x_inLow[sp.today & sp.xMask] = inLow;
      sp.x_inClose[sp.today & sp.xMask] = inClose;
      /* Set the lowest low */
      tmp = sp.x_inLow[sp.today & sp.xMask];
      if( sp.lowestIdx < sp.trailingIdx ) {
         sp.lowestIdx = sp.trailingIdx;
         sp.lowest = sp.x_inLow[sp.lowestIdx & sp.xMask];
         sp.i = sp.lowestIdx;
         while( ++sp.i <= sp.today ) {
            tmp = sp.x_inLow[sp.i & sp.xMask];
            if( tmp < sp.lowest ) {
               sp.lowestIdx = sp.i;
               sp.lowest = tmp;
            }
         }
      } else if( tmp <= sp.lowest ) {
         sp.lowestIdx = sp.today;
         sp.lowest = tmp;
      }
      /* Set the highest high */
      tmp = sp.x_inHigh[sp.today & sp.xMask];
      if( sp.highestIdx < sp.trailingIdx ) {
         sp.highestIdx = sp.trailingIdx;
         sp.highest = sp.x_inHigh[sp.highestIdx & sp.xMask];
         sp.i = sp.highestIdx;
         while( ++sp.i <= sp.today ) {
            tmp = sp.x_inHigh[sp.i & sp.xMask];
            if( tmp > sp.highest ) {
               sp.highestIdx = sp.i;
               sp.highest = tmp;
            }
         }
      } else if( tmp >= sp.highest ) {
         sp.highestIdx = sp.today;
         sp.highest = tmp;
      }
      /* Divide by the range itself and scale after: the guard has to test the
       * very expression the division uses, or a scaling step can carry a
       * guarded-non-zero into a zero divisor.
       *
       * The band is the range against ITS OWN two extremes, not a fixed
       * constant: the range carries the quote unit, so a constant answers
       * "flat" for every window of an instrument quoted below it (issue #253).
       * It absorbs the machine-flat window an exact test would divide into
       * [0,100] noise (issue #107 / STOCHRSI).
       */
      if( !(Math.abs(sp.highest - sp.lowest) <= 0.00000000000001 * (Math.abs(sp.highest) + Math.abs(sp.lowest))) ) {
         cur_tempBuffer = (sp.x_inClose[sp.today & sp.xMask] - sp.lowest) / (sp.highest - sp.lowest) * 100.0;
      } else {
         cur_tempBuffer = 50.0;
      }
      sp.trailingIdx += 1;
      sp.today += 1;
      /* Pipeline the new bar through the sub-streams (batch tail order). */
      cur_tempBuffer = sp.sub0.update(cur_tempBuffer);
      cur_outSlowD = sp.sub1.update(cur_tempBuffer);
      sp.cur_outSlowK = cur_tempBuffer;
      sp.cur_outSlowD = cur_outSlowD;
   }
   private RetCode stochOpenImpl( StochStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType, MInteger outBegIdx, MInteger outNBElement, double outSlowK[], double outSlowD[], int outStride )
   {
      RetCode retCode;
      double lowest;
      double highest;
      double tmp = 0;
      double[] tempBuffer;
      int outIdx;
      int lowestIdx;
      int highestIdx;
      int lookbackTotal;
      int lookbackK;
      int lookbackKSlow;
      int lookbackDSlow;
      int trailingIdx;
      int today;
      int i;
      int slowKIdx;
      int bufferIsAllocated;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length || inClose.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastK_Period == Integer.MIN_VALUE ) {
         optInFastK_Period = 5;
      } else if( optInFastK_Period < 1 || optInFastK_Period > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowK_Period == Integer.MIN_VALUE ) {
         optInSlowK_Period = 3;
      } else if( optInSlowK_Period < 1 || optInSlowK_Period > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowK_MAType == MAType.DEFAULT ) {
         optInSlowK_MAType = MAType.SMA;
      }
      if( optInSlowD_Period == Integer.MIN_VALUE ) {
         optInSlowD_Period = 3;
      } else if( optInSlowD_Period < 1 || optInSlowD_Period > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowD_MAType == MAType.DEFAULT ) {
         optInSlowD_MAType = MAType.SMA;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( historyLen < stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      double[] sc_outSlowK = outStride == 1 ? outSlowK : new double[historyLen];
      double[] sc_outSlowD = outStride == 1 ? outSlowD : new double[historyLen];
      i = 0;
      /* Identify the lookback needed. */
      lookbackK = optInFastK_Period - 1;
      lookbackKSlow = maLookback(optInSlowK_Period, optInSlowK_MAType);
      lookbackDSlow = maLookback(optInSlowD_Period, optInSlowD_MAType);
      lookbackTotal = lookbackK + lookbackDSlow + lookbackKSlow;
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         /* Succeed... but no data in the output. */
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Do the K calculation:
       *
       *    Kt = 100 x ((Ct-Lt)/(Ht-Lt))
       *
       * Kt is today stochastic
       * Ct is today closing price.
       * Lt is the lowest price of the last K Period (including today)
       * Ht is the highest price of the last K Period (including today)
       */
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows the input and
       * output to be the same buffer.
       */
      outIdx = 0;
      /* Calculate just enough K for ending up with the caller
       * requested range. (The range of k must consider all
       * the lookback involve with the smoothing).
       */
      /* The first-bar seed: Fast-K starts on its first bar, so Slow-K seeds
       * there; %D seeds on the first Slow-K the call uses, as by default. A type
       * with no stage reads only its own window, so its values do not move.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         slowKIdx = startIdx - lookbackDSlow - lookbackK;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         slowKIdx = 0;
      }
      today = trailingIdx + lookbackK;
      highestIdx = -1;
      lowestIdx = highestIdx;
      lowest = 0.0;
      highest = lowest;
      /* Allocate a temporary buffer large enough to
       * store the K.
       *
       * When outSlowK aliases a price input the caller buffer doubles as the
       * scratch, saving one allocation: the K writes trail the min/max window
       * reads, and the final memmove is overlap-safe. outSlowD must NOT be
       * elected: the %D ma() below would then run in place over the smoothed K
       * that the memmove into outSlowK still needs (issue #130).
       */
      bufferIsAllocated = 0;
      if( sc_outSlowK == inHigh || sc_outSlowK == inLow || sc_outSlowK == inClose ) {
         tempBuffer = sc_outSlowK;
      } else {
         bufferIsAllocated = 1;
         tempBuffer = new double[(int)((endIdx - today + 1) * 1)];
      }
      /* Do the K calculation. The window is rescanned only when a cached
       * extremum drops out of it.
       */
      while( today <= endIdx ) {
         /* Set the lowest low */
         tmp = inLow[today];
         if( lowestIdx < trailingIdx ) {
            lowestIdx = trailingIdx;
            lowest = inLow[lowestIdx];
            i = lowestIdx;
            while( ++i <= today ) {
               tmp = inLow[i];
               if( tmp < lowest ) {
                  lowestIdx = i;
                  lowest = tmp;
               }
            }
         } else if( tmp <= lowest ) {
            lowestIdx = today;
            lowest = tmp;
         }
         /* Set the highest high */
         tmp = inHigh[today];
         if( highestIdx < trailingIdx ) {
            highestIdx = trailingIdx;
            highest = inHigh[highestIdx];
            i = highestIdx;
            while( ++i <= today ) {
               tmp = inHigh[i];
               if( tmp > highest ) {
                  highestIdx = i;
                  highest = tmp;
               }
            }
         } else if( tmp >= highest ) {
            highestIdx = today;
            highest = tmp;
         }
         /* Divide by the range itself and scale after: the guard has to test the
          * very expression the division uses, or a scaling step can carry a
          * guarded-non-zero into a zero divisor.
          *
          * The band is the range against ITS OWN two extremes, not a fixed
          * constant: the range carries the quote unit, so a constant answers
          * "flat" for every window of an instrument quoted below it (issue #253).
          * It absorbs the machine-flat window an exact test would divide into
          * [0,100] noise (issue #107 / STOCHRSI).
          */
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempBuffer[outIdx++] = (inClose[today] - lowest) / (highest - lowest) * 100.0;
         } else {
            tempBuffer[outIdx++] = 50.0;
         }
         trailingIdx += 1;
         today += 1;
      }
      /* Un-smoothed K calculation completed. This K calculation is not returned
       * to the caller. It is always smoothed and then return.
       * Some documentation will refer to the smoothed version as being
       * "K-Slow", but often this end up to be shorten to "K".
       */
      /* Sub-stream 0: ma over `tempBuffer`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub0 = maOpenInternal(java.util.Arrays.copyOfRange(tempBuffer, 0, (outIdx - 1) + 1), slowKIdx, optInSlowK_Period, optInSlowK_MAType);
      OutRange _xr0 = ma(slowKIdx, outIdx - 1, tempBuffer, optInSlowK_Period, optInSlowK_MAType, tempBuffer);
      outBegIdx.value = _xr0.begIdx();
      outNBElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         /* Something wrong happen? No further data? */
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Calculate the %D which is simply a moving average of
       * the already smoothed %K.
       */
      /* Sub-stream 1: ma over `tempBuffer`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub1 = maOpenAndFillInternal(java.util.Arrays.copyOfRange(tempBuffer, 0, (outNBElement.value - 1) + 1), 0, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, sc_outSlowD);
      retCode = RetCode.SUCCESS;
      /* Copy tempBuffer into the caller buffer.
       * (Calculation could not be done directly in the
       *  caller buffer because more input data then the
       *  requested range was needed for doing %D).
       */
      /* memmove, not memcpy: tempBuffer aliases outSlowK when the caller buffer is
       * reused as scratch, so source and destination overlap (issue #94).
       */
      System.arraycopy(tempBuffer, lookbackDSlow, sc_outSlowK, 0, outNBElement.value * 1);
      /* Note: Keep the outBegIdx relative to the
       *       caller input before returning.
       */
      outBegIdx.value = startIdx;
      /* Capture the live producer state + sub handles. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* Capture the live batch state into the handle. */
      int capX = today - trailingIdx + 1;
      if( capX < 1 || capX > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int physX = 1;
      while( physX < capX ) {
         physX <<= 1;
      }
      double[] capX_inHigh = new double[physX];
      double[] capX_inLow = new double[physX];
      double[] capX_inClose = new double[physX];
      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {
         capX_inHigh[fillJ & (physX - 1)] = inHigh[fillJ];
         capX_inLow[fillJ & (physX - 1)] = inLow[fillJ];
         capX_inClose[fillJ & (physX - 1)] = inClose[fillJ];
      }
      sp.optInFastK_Period = optInFastK_Period;
      sp.optInSlowK_Period = optInSlowK_Period;
      sp.optInSlowK_MAType = optInSlowK_MAType;
      sp.optInSlowD_Period = optInSlowD_Period;
      sp.optInSlowD_MAType = optInSlowD_MAType;
      sp.lowest = lowest;
      sp.highest = highest;
      sp.lowestIdx = lowestIdx;
      sp.highestIdx = highestIdx;
      sp.trailingIdx = trailingIdx;
      sp.i = i;
      sp.today = today;
      sp.xMask = physX - 1;
      sp.x_inHigh = capX_inHigh;
      sp.x_inLow = capX_inLow;
      sp.x_inClose = capX_inClose;
      sp.sub0 = sub0;
      sp.sub1 = sub1;
      sp.cur_outSlowK = sc_outSlowK[outNBElement.value - 1];
      sp.cur_outSlowD = sc_outSlowD[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* stochOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   StochStream stochOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType, MInteger outBegIdx, MInteger outNBElement, double outSlowK[], double outSlowD[] )
   {
      StochStream sp = new StochStream(this);
      RetCode retCode = stochOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("STOCH openAndFill", inHigh.length, startIdx, stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType));
      }
      throw streamFailure("STOCH openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind stochOpen (composition seam). */
   StochStream stochOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType )
   {
      StochStream sp = new StochStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outSlowK = new double[1];
      double[] sink_outSlowD = new double[1];
      RetCode retCode = stochOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, sink_outSlowK, sink_outSlowD, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("STOCH open", inHigh.length, startIdx, stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType));
      }
      throw streamFailure("STOCH open", retCode);
   }
   /**
    * Open a live STOCH stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#stoch} at that bar.
    * <p>The history must hold at least {@code stochLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link MAType#DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public StochStream stochOpen( double inHigh[], double inLow[], double inClose[], int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType )
   {
      requireArgument("STOCH open", "inHigh", inHigh);
      requireHistory("STOCH open", inHigh.length);
      requireArgument("STOCH open", "optInSlowK_MAType", optInSlowK_MAType);
      requireArgument("STOCH open", "optInSlowD_MAType", optInSlowD_MAType);
      requireArgument("STOCH open", "inLow", inLow);
      requireArgument("STOCH open", "inClose", inClose);
      requireHistoryLength("STOCH open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("STOCH open", "inClose", inClose.length, inHigh.length);
      return stochOpenInternal(inHigh, inLow, inClose, 0, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType);
   }
   /**
    * {@link Core#stochOpen} that also fills the output array(s) bit-identically
    * to {@link Core#stoch} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link StochStream#outRange()}.
    */
   public StochStream stochOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInFastK_Period, int optInSlowK_Period, MAType optInSlowK_MAType, int optInSlowD_Period, MAType optInSlowD_MAType, double outSlowK[], double outSlowD[] )
   {
      requireArgument("STOCH openAndFill", "inHigh", inHigh);
      requireHistory("STOCH openAndFill", inHigh.length);
      requireArgument("STOCH openAndFill", "optInSlowK_MAType", optInSlowK_MAType);
      requireArgument("STOCH openAndFill", "optInSlowD_MAType", optInSlowD_MAType);
      requireArgument("STOCH openAndFill", "inLow", inLow);
      requireArgument("STOCH openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("STOCH openAndFill", inHigh.length, stochLookback(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType));
      requireHistoryLength("STOCH openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("STOCH openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("STOCH openAndFill", "outSlowK", outSlowK, guardOutLen);
      requireLength("STOCH openAndFill", "outSlowD", outSlowD, guardOutLen);
      if( outSlowK == inHigh || outSlowK == inLow || outSlowK == inClose || outSlowK == outSlowD || outSlowD == inHigh || outSlowD == inLow || outSlowD == inClose ) {
         throw streamFailure("STOCH openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return stochOpenAndFillInternal(inHigh, inLow, inClose, 0, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
   }
