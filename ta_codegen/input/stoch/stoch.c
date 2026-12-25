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

int stoch_lookback(int optInFastK_Period, int optInSlowK_Period, TA_MAType optInSlowK_MAType, int optInSlowD_Period, TA_MAType optInSlowD_MAType)
{
   int retValue;

   /* Account for the initial data needed for Fast-K. */
   retValue = (optInFastK_Period - 1);

   /* Add the smoothing being done for %K slow */
   retValue += ma_lookback( optInSlowK_Period, optInSlowK_MAType );

   /* Add the smoothing being done for %D slow. */
   retValue += ma_lookback( optInSlowD_Period, optInSlowD_MAType );

   return retValue;
}

TA_RetCode stoch(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInFastK_Period,
   int optInSlowK_Period,
   TA_MAType optInSlowK_MAType,
   int optInSlowD_Period,
   TA_MAType optInSlowD_MAType,
   int *outBegIdx, int *outNBElement,
   double outSlowK[],
   double outSlowD[])
{
   CIRCBUF_PROLOG(sufHighest,double,30);
   CIRCBUF_PROLOG(preHighest,double,30);
   CIRCBUF_PROLOG(sufLowest,double,30);
   CIRCBUF_PROLOG(preLowest,double,30);
   TA_RetCode retCode;
   double lowest, highest, tmp;
   double *tempBuffer;
   int outIdx;
   int lookbackTotal, lookbackK, lookbackKSlow, lookbackDSlow;
   int trailingIdx, today, i;
   int slowKIdx;
   int bufferIsAllocated;
   int blockStart, nAvail, m, blockNext;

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
   lookbackK      = optInFastK_Period-1;
   lookbackKSlow = ma_lookback( optInSlowK_Period, optInSlowK_MAType );
   lookbackDSlow = ma_lookback( optInSlowD_Period, optInSlowD_MAType );
   lookbackTotal  = lookbackK + lookbackDSlow + lookbackKSlow;

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      /* Succeed... but no data in the output. */
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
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
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      slowKIdx    = startIdx-lookbackDSlow-lookbackK;
   }
   else
   {
      trailingIdx = startIdx-lookbackTotal;
      slowKIdx    = 0;
   }
   today       = trailingIdx+lookbackK;

   CIRCBUF_INIT( sufHighest, double, optInFastK_Period );
   CIRCBUF_INIT( preHighest, double, optInFastK_Period );
   CIRCBUF_INIT( sufLowest, double, optInFastK_Period );
   CIRCBUF_INIT( preLowest, double, optInFastK_Period );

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

   if( (outSlowK == inHigh) ||
      (outSlowK == inLow)  ||
      (outSlowK == inClose) )
   {
      tempBuffer = outSlowK;
   }
   else
   {
      bufferIsAllocated = 1;
      tempBuffer = malloc((endIdx-today+1) * sizeof(double));
      if( !tempBuffer )
      {
         CIRCBUF_DESTROY(sufHighest);
         CIRCBUF_DESTROY(preHighest);
         CIRCBUF_DESTROY(sufLowest);
         CIRCBUF_DESTROY(preLowest);
         *outBegIdx = 0;
         *outNBElement = 0;
         return TA_ALLOC_ERR;
      }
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

   while( today <= endIdx )
   {
      /* Keep the incumbent on a tie, in all three passes: that is what lets
       * each select compile to a single min/max instruction.
       */
      i = blockStart + optInFastK_Period - 1;
      highest = inHigh[i];
      lowest = inLow[i];
      sufHighest[optInFastK_Period - 1] = highest;
      sufLowest[optInFastK_Period - 1] = lowest;
      TA_UNROLL(4)
      while( i > blockStart )
      {
         i--;
         tmp = inHigh[i];
         if( tmp > highest )
         {
            highest = tmp;
         }
         tmp = inLow[i];
         if( tmp < lowest )
         {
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
       * [0,100] noise (issue #107 / STOCHRSI). */
      if( !TA_IS_ZERO_SCALED(highest-lowest, fabs(highest)+fabs(lowest)) )
         tempBuffer[outIdx++] = ((inClose[today]-lowest)/(highest-lowest))*100.0;
      else
         tempBuffer[outIdx++] = 50.0;
      today++;
      if( today <= endIdx )
      {
         /* Prefix extrema of the next block, clamped to what remains. */
         blockNext = blockStart + optInFastK_Period;
         nAvail = endIdx - blockNext + 1;
         if( nAvail > optInFastK_Period - 1 )
         {
            nAvail = optInFastK_Period - 1;
         }
         highest = inHigh[blockNext];
         lowest = inLow[blockNext];
         preHighest[0] = highest;
         preLowest[0] = lowest;
         i = 1;
         TA_UNROLL(4)
         while( i < nAvail )
         {
            tmp = inHigh[blockNext + i];
            if( tmp > highest )
            {
               highest = tmp;
            }
            tmp = inLow[blockNext + i];
            if( tmp < lowest )
            {
               lowest = tmp;
            }
            preHighest[i] = highest;
            preLowest[i] = lowest;
            i++;
         }

         /* The bar emitted for offset m is today+m-1. */
         m = 1;
         while( m <= nAvail )
         {
            highest = sufHighest[m];
            if( preHighest[m - 1] > highest )
            {
               highest = preHighest[m - 1];
            }
            lowest = sufLowest[m];
            if( preLowest[m - 1] < lowest )
            {
               lowest = preLowest[m - 1];
            }
            if( !TA_IS_ZERO_SCALED(highest-lowest, fabs(highest)+fabs(lowest)) )
               tempBuffer[outIdx++] = ((inClose[today + m - 1]-lowest)/(highest-lowest))*100.0;
            else
               tempBuffer[outIdx++] = 50.0;
            m++;
         }
         today = today + nAvail;
      }
      blockStart = blockStart + optInFastK_Period;
   }

   CIRCBUF_DESTROY(sufHighest);
   CIRCBUF_DESTROY(preHighest);
   CIRCBUF_DESTROY(sufLowest);
   CIRCBUF_DESTROY(preLowest);

   /* Un-smoothed K calculation completed. This K calculation is not returned
    * to the caller. It is always smoothed and then return.
    * Some documentation will refer to the smoothed version as being
    * "K-Slow", but often this end up to be shorten to "K".
    */
   retCode = ma( slowKIdx, outIdx-1,
      tempBuffer, optInSlowK_Period,
      optInSlowK_MAType,
      outBegIdx, outNBElement, tempBuffer );

   if( (retCode != TA_SUCCESS ) || (*outNBElement == 0) )
   {
      if (bufferIsAllocated) { free(tempBuffer); }
      /* Something wrong happen? No further data? */
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* Calculate the %D which is simply a moving average of
    * the already smoothed %K.
    */
   retCode = ma( 0, *outNBElement-1,
      tempBuffer, optInSlowD_Period,
      optInSlowD_MAType,
      outBegIdx, outNBElement, outSlowD );

   if( retCode != TA_SUCCESS )
   {
      /* Something wrong happen while processing %D? */
      if (bufferIsAllocated) { free(tempBuffer); }
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* Copy tempBuffer into the caller buffer.
    * (Calculation could not be done directly in the
    *  caller buffer because more input data then the
    *  requested range was needed for doing %D).
    */
   /* memmove, not memcpy: tempBuffer aliases outSlowK when the caller buffer is
    * reused as scratch, so source and destination overlap (issue #94). */
   memmove(outSlowK, &tempBuffer[lookbackDSlow], (*outNBElement) * sizeof(double));

   if (bufferIsAllocated) { free(tempBuffer); }

   /* Note: Keep the outBegIdx relative to the
    *       caller input before returning.
    */
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} the block scan cannot be a per-bar automaton */
/* PRAGMA TA_ALT={BATCH,GO} gc keeps the block scan slower than the rescan */
/* PRAGMA TA_ALT={BATCH,TS} V8 gains nothing from the block scan */
TA_RetCode stoch_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInFastK_Period,
   int optInSlowK_Period,
   TA_MAType optInSlowK_MAType,
   int optInSlowD_Period,
   TA_MAType optInSlowD_MAType,
   int *outBegIdx, int *outNBElement,
   double outSlowK[],
   double outSlowD[])
{
   TA_RetCode retCode;
   double lowest, highest, tmp;
   double *tempBuffer;
   int outIdx, lowestIdx, highestIdx;
   int lookbackTotal, lookbackK, lookbackKSlow, lookbackDSlow;
   int trailingIdx, today, i = 0;
   int slowKIdx;
   int bufferIsAllocated;

   /* Identify the lookback needed. */
   lookbackK      = optInFastK_Period-1;
   lookbackKSlow = ma_lookback( optInSlowK_Period, optInSlowK_MAType );
   lookbackDSlow = ma_lookback( optInSlowD_Period, optInSlowD_MAType );
   lookbackTotal  = lookbackK + lookbackDSlow + lookbackKSlow;

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      /* Succeed... but no data in the output. */
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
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
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      slowKIdx    = startIdx-lookbackDSlow-lookbackK;
   }
   else
   {
      trailingIdx = startIdx-lookbackTotal;
      slowKIdx    = 0;
   }
   today       = trailingIdx+lookbackK;
   lowestIdx   = highestIdx = -1;
   highest = lowest = 0.0;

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

   if( (outSlowK == inHigh) ||
      (outSlowK == inLow)  ||
      (outSlowK == inClose) )
   {
      tempBuffer = outSlowK;
   }
   else
   {
      bufferIsAllocated = 1;
      tempBuffer = malloc((endIdx-today+1) * sizeof(double));
      if( !tempBuffer )
      {
         *outBegIdx = 0;
         *outNBElement = 0;
         return TA_ALLOC_ERR;
      }
   }

   /* Do the K calculation. The window is rescanned only when a cached
    * extremum drops out of it.
    */
   while( today <= endIdx )
   {
      /* Set the lowest low */
      tmp = inLow[today];
      if( lowestIdx < trailingIdx )
      {
         lowestIdx = trailingIdx;
         lowest = inLow[lowestIdx];
         i = lowestIdx;
         while( ++i<=today )
         {
            tmp = inLow[i];
            if( tmp < lowest )
            {
               lowestIdx = i;
               lowest = tmp;
            }
         }
      }
      else if( tmp <= lowest )
      {
         lowestIdx = today;
         lowest = tmp;
      }

      /* Set the highest high */
      tmp = inHigh[today];
      if( highestIdx < trailingIdx )
      {
         highestIdx = trailingIdx;
         highest = inHigh[highestIdx];
         i = highestIdx;
         while( ++i<=today )
         {
            tmp = inHigh[i];
            if( tmp > highest )
            {
               highestIdx = i;
               highest = tmp;
            }
         }
      }
      else if( tmp >= highest )
      {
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
       * [0,100] noise (issue #107 / STOCHRSI). */
      if( !TA_IS_ZERO_SCALED(highest-lowest, fabs(highest)+fabs(lowest)) )
         tempBuffer[outIdx++] = ((inClose[today]-lowest)/(highest-lowest))*100.0;
      else
         tempBuffer[outIdx++] = 50.0;

      trailingIdx++;
      today++;
   }

   /* Un-smoothed K calculation completed. This K calculation is not returned
    * to the caller. It is always smoothed and then return.
    * Some documentation will refer to the smoothed version as being
    * "K-Slow", but often this end up to be shorten to "K".
    */
   retCode = ma( slowKIdx, outIdx-1,
      tempBuffer, optInSlowK_Period,
      optInSlowK_MAType,
      outBegIdx, outNBElement, tempBuffer );

   if( (retCode != TA_SUCCESS ) || (*outNBElement == 0) )
   {
      if (bufferIsAllocated) { free(tempBuffer); }
      /* Something wrong happen? No further data? */
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* Calculate the %D which is simply a moving average of
    * the already smoothed %K.
    */
   retCode = ma( 0, *outNBElement-1,
      tempBuffer, optInSlowD_Period,
      optInSlowD_MAType,
      outBegIdx, outNBElement, outSlowD );

   if( retCode != TA_SUCCESS )
   {
      /* Something wrong happen while processing %D? */
      if (bufferIsAllocated) { free(tempBuffer); }
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* Copy tempBuffer into the caller buffer.
    * (Calculation could not be done directly in the
    *  caller buffer because more input data then the
    *  requested range was needed for doing %D).
    */
   /* memmove, not memcpy: tempBuffer aliases outSlowK when the caller buffer is
    * reused as scratch, so source and destination overlap (issue #94). */
   memmove(outSlowK, &tempBuffer[lookbackDSlow], (*outNBElement) * sizeof(double));

   if (bufferIsAllocated) { free(tempBuffer); }

   /* Note: Keep the outBegIdx relative to the
    *       caller input before returning.
    */
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}
