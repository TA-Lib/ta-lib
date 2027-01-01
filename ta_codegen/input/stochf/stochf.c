/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  EKO      echo999@ifrance.com
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  010802 MF    Template creation.
 *  051103 EKO   Found bug and fix related to outFastD.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  071026 MF,CC Fix #107. Guard the Fast-K division with TA_IS_ZERO, not an
 *               exact `diff != 0.0`, so a machine-flat window yields 0 instead
 *               of dividing a sub-epsilon residue into [0,100] noise (STOCHRSI).
 *  072026 MF,CC Fix #130. Never elect outFastD as the K scratch buffer: %D's
 *               in-place ma() destroyed the raw K before the final copy.
 *  082326 MF,CC Fix #253. Scale that guard to the window's own extremes: the
 *               fixed band zeroed the whole output for any instrument quoted
 *               small enough to fall under it.
 *  082726 MF,CC Drop the dead retCode block after the copy: the rejection is
 *               already answered above it, and the shape reads like #269.
 *  090626 MF,CC Fix #390. Divide by the range, scale after: the hoisted
 *               `(highest-lowest)/100.0` underflowed to 0.0 on a denormal
 *               range that the guard still called "not flat".
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122426 MF,CC #763. A flat window answers the neutral 50, not 0.
 *  122926 MF,CC Block-scan the batch Fast-K window extremes, as STOCH does; the
 *               stream and the batch of the languages it slows keep stochf_ALT1.
 */

int stochf_lookback(int optInFastK_Period, int optInFastD_Period, TA_MAType optInFastD_MAType)
{
   int retValue;

   /* Account for the initial data needed for Fast-K. */
   retValue = (optInFastK_Period - 1);

   /* Add the smoothing being done for Fast-D */
   retValue += ma_lookback( optInFastD_Period, optInFastD_MAType );

   return retValue;
}

TA_RetCode stochf(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInFastK_Period,
   int optInFastD_Period,
   TA_MAType optInFastD_MAType,
   int *outBegIdx, int *outNBElement,
   double outFastK[],
   double outFastD[])
{
   CIRCBUF_PROLOG(sufHighest,double,30);
   CIRCBUF_PROLOG(preHighest,double,30);
   CIRCBUF_PROLOG(sufLowest,double,30);
   CIRCBUF_PROLOG(preLowest,double,30);
   TA_RetCode retCode;
   double lowest, highest, tmp;
   double *tempBuffer;
   int outIdx;
   int lookbackTotal, lookbackK, lookbackFastD;
   int trailingIdx, today, i;
   int fastDIdx;
   int blockStart, nAvail, m, blockNext;

   int bufferIsAllocated;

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
   lookbackFastD = ma_lookback( optInFastD_Period, optInFastD_MAType );
   lookbackTotal  = lookbackK + lookbackFastD;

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
   /* The first-bar seed: Fast-K starts on its first bar, so Fast-D seeds
    * there. A type with no stage reads only its own window, so its values do
    * not move. fastDIdx is startIdx's slot in tempBuffer.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      fastDIdx    = startIdx-lookbackK;
   }
   else
   {
      trailingIdx = startIdx-lookbackTotal;
      fastDIdx    = lookbackFastD;
   }
   today       = trailingIdx+lookbackK;

   CIRCBUF_INIT( sufHighest, double, optInFastK_Period );
   CIRCBUF_INIT( preHighest, double, optInFastK_Period );
   CIRCBUF_INIT( sufLowest, double, optInFastK_Period );
   CIRCBUF_INIT( preLowest, double, optInFastK_Period );

   /* Allocate a temporary buffer large enough to
    * store the K.
    *
    * When outFastK aliases a price input the caller buffer doubles as the
    * scratch, saving one allocation. That is safe because the K of bar b is
    * stored at an index no higher than b-lookbackK, below every bar the block
    * scan reads afterwards. The final memmove is overlap-safe. outFastD must
    * NOT be elected: the %D ma() below would then run in place over the raw K
    * that the memmove into outFastK still needs (issue #130).
    */
   bufferIsAllocated = 0;

   if( (outFastK == inHigh) ||
      (outFastK == inLow)  ||
      (outFastK == inClose) )
   {
      tempBuffer = outFastK;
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
    * tier runs stochf_ALT1 below.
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

   /* Fast-K calculation completed. This K calculation is returned
    * to the caller. It is smoothed to become Fast-D.
    */
   retCode = ma( fastDIdx, outIdx-1,
      tempBuffer, optInFastD_Period,
      optInFastD_MAType,
      outBegIdx, outNBElement, outFastD );

   if( (retCode != TA_SUCCESS ) || (*outNBElement) == 0 )
   {
      if (bufferIsAllocated) { free(tempBuffer); }
      /* Something wrong happen? No further data? */
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* Copy tempBuffer into the caller buffer.
    * (Calculation could not be done directly in the
    *  caller buffer because more input data then the
    *  requested range was needed for doing %D).
    */
   /* memmove, not memcpy: tempBuffer aliases outFastK when the caller buffer is
    * reused as scratch, so source and destination overlap (issue #94). */
   memmove(outFastK, &tempBuffer[fastDIdx], (*outNBElement) * sizeof(double));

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
/* PRAGMA TA_ALT={BATCH,JAVA} C2 is slower with it at the default period */
/* PRAGMA TA_ALT={BATCH,WASM} on x86-64 V8 makes the block scan's picks branches */
TA_RetCode stochf_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInFastK_Period,
   int optInFastD_Period,
   TA_MAType optInFastD_MAType,
   int *outBegIdx, int *outNBElement,
   double outFastK[],
   double outFastD[])
{
   TA_RetCode retCode;
   double lowest, highest, tmp;
   double *tempBuffer;
   int outIdx, lowestIdx, highestIdx;
   int lookbackTotal, lookbackK, lookbackFastD;
   int trailingIdx, today, i = 0;
   int fastDIdx;

   int bufferIsAllocated;

   /* Identify the lookback needed. */
   lookbackK      = optInFastK_Period-1;
   lookbackFastD = ma_lookback( optInFastD_Period, optInFastD_MAType );
   lookbackTotal  = lookbackK + lookbackFastD;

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
   /* The first-bar seed: Fast-K starts on its first bar, so Fast-D seeds
    * there. A type with no stage reads only its own window, so its values do
    * not move. fastDIdx is startIdx's slot in tempBuffer.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      fastDIdx    = startIdx-lookbackK;
   }
   else
   {
      trailingIdx = startIdx-lookbackTotal;
      fastDIdx    = lookbackFastD;
   }
   today       = trailingIdx+lookbackK;
   lowestIdx   = highestIdx = -1;
   highest = lowest = 0.0;

   /* Allocate a temporary buffer large enough to
    * store the K.
    *
    * When outFastK aliases a price input the caller buffer doubles as the
    * scratch, saving one allocation: the K writes trail the min/max window
    * reads, and the final memmove is overlap-safe. outFastD must NOT be
    * elected: the %D ma() below would then run in place over the raw K
    * that the memmove into outFastK still needs (issue #130).
    */
   bufferIsAllocated = 0;

   if( (outFastK == inHigh) ||
      (outFastK == inLow)  ||
      (outFastK == inClose) )
   {
      tempBuffer = outFastK;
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

   /* Do the K calculation */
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

   /* Fast-K calculation completed. This K calculation is returned
    * to the caller. It is smoothed to become Fast-D.
    */
   retCode = ma( fastDIdx, outIdx-1,
      tempBuffer, optInFastD_Period,
      optInFastD_MAType,
      outBegIdx, outNBElement, outFastD );

   if( (retCode != TA_SUCCESS ) || (*outNBElement) == 0 )
   {
      if (bufferIsAllocated) { free(tempBuffer); }
      /* Something wrong happen? No further data? */
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* Copy tempBuffer into the caller buffer.
    * (Calculation could not be done directly in the
    *  caller buffer because more input data then the
    *  requested range was needed for doing %D).
    */
   /* memmove, not memcpy: tempBuffer aliases outFastK when the caller buffer is
    * reused as scratch, so source and destination overlap (issue #94). */
   memmove(outFastK, &tempBuffer[fastDIdx], (*outNBElement) * sizeof(double));

   if (bufferIsAllocated) { free(tempBuffer); }

   /* Note: Keep the outBegIdx relative to the
    *       caller input before returning.
    */
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}
