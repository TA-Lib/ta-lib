/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  RM       Robert Meier
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120307 RM     Initial Version
 *  120907 MF     Handling of a few limit cases
 *  071226 MF,CC  Fused single-loop rewrite: maintain the three band running
 *                sums (close for the middle band; the pointwise High/Low map for
 *                the upper/lower bands) over one shared trailing window, instead
 *                of two scratch buffers + three sma() calls. Enables streaming
 *                and is bit-identical to the prior three-SMA form (verified vs
 *                v0.6.4).
 *  082326 MF,CC  Fix #253. Scale the High+Low cancellation test to its own
 *                operands instead of the fixed TA_IS_ZERO band, which widened
 *                the bands of any instrument quoted small enough to fall
 *                under it.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  122026 MF,CC  TA_SMA's periodic re-sum, in batch and stream (#690).
 *  122426 MF,CC  Fix #762. A window of one price has all three bands on it.
 */

int accbands_lookback(int optInTimePeriod)
{
   return sma_lookback( optInTimePeriod );
}

TA_RetCode accbands(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   double periodTotalUpper;
   double periodTotalMiddle;
   double periodTotalLower;
   double tempUpper;
   double tempLower;
   double trailingUpper;
   double trailingMiddle;
   double trailingLower;
   double tempReal, flatTotal;
   double u0, u1, u2, u3, m0, m1, m2, m3, l0, l1, l2, l3;
   int i, j;
   int outIdx;
   int trailingIdx;
   int lookbackTotal;
   int runEndIdx, blockEndIdx, resumInterval, nbFlat;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = sma_lookback( optInTimePeriod );

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Each band is a simple moving average maintained as a running sum over a
    * shared trailing window (all three share optInTimePeriod, so one trailing
    * index walks all three windows in lockstep):
    *    middle = SMA( close )
    *    upper  = SMA( high * (1 + 4*(high-low)/(high+low)) )
    *    lower  = SMA( low  * (1 - 4*(high-low)/(high+low)) )
    * When high+low is zero the upper/lower map degenerates to high/low.
    * Each accumulator keeps sma.c's running-sum order and its periodic
    * re-sum, so a band is TA_SMA over its mapped series bit for bit. The
    * High/Low map is a pure function recomputed from the raw bar. The leaving
    * values start at 0.0, so the first step is the exact add that ends sma.c's
    * seed.
    */
   periodTotalUpper = 0.0;
   periodTotalMiddle = 0.0;
   periodTotalLower = 0.0;
   trailingIdx = startIdx - lookbackTotal;

   /* Warm up the running sums with the initial period,
    * except for the last value.
    */
   i = trailingIdx;
   while( i < startIdx )
   {
      /* The band factor 4*(H-L)/(H+L) is a ratio of two prices, so it is
       * scale-free -- but H+L is a sum that CANCELS when the two prices have
       * opposite signs, and the factor then blows up on what is left of the
       * operands' last bits. Test the sum against ITS OWN operands, not against
       * a fixed band: an absolute threshold answers "cancelled" for every bar
       * of an instrument quoted small enough to fall under it, and widened
       * every band it touched (issue #253). Same test on all three sites, so
       * the bar that enters a running sum is the one that later leaves it.
       */
      tempReal = inHigh[i] + inLow[i];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[i]) + fabs(inLow[i])) )
      {
         tempReal = 4*(inHigh[i]-inLow[i])/tempReal;
         periodTotalUpper += inHigh[i]*(1+tempReal);
         periodTotalLower += inLow[i]*(1-tempReal);
      }
      else
      {
         periodTotalUpper += inHigh[i];
         periodTotalLower += inLow[i];
      }
      periodTotalMiddle += inClose[i];
      i = i + 1;
   }

   /* Proceed with the calculation for the requested range.
    * Note that this algorithm allows the input and output to be the
    * same buffer: every trailing bar is read before any output is written.
    */
   trailingUpper = 0.0;
   trailingMiddle = 0.0;
   trailingLower = 0.0;
   outIdx = 0;
   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   runEndIdx = startIdx + resumInterval - 1;
   while( i <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;

      while( i <= runEndIdx )
      {
         /* A window the test below corrects has next to no range on any of its
          * bars: one bar per window finds it, and a moving price skips the test.
          * By short blocks, so the bars are still in the cache when the loop
          * reads them.
          */
         blockEndIdx = i + 511;
         if( blockEndIdx > runEndIdx )
            blockEndIdx = runEndIdx;
         nbFlat = 0;
         for( j = i - lookbackTotal; j <= blockEndIdx; j += optInTimePeriod )
         {
            if( inHigh[j]-inLow[j] <= 1e-6*fabs(inHigh[j]) )
               nbFlat++;
         }

         while( i <= blockEndIdx )
         {
            tempReal = inHigh[i] + inLow[i];
            if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[i]) + fabs(inLow[i])) )
            {
               tempReal = 4*(inHigh[i]-inLow[i])/tempReal;
               tempUpper = inHigh[i]*(1+tempReal);
               tempLower = inLow[i]*(1-tempReal);
            }
            else
            {
               tempUpper = inHigh[i];
               tempLower = inLow[i];
            }
            periodTotalUpper += (tempUpper - trailingUpper);
            periodTotalMiddle += (inClose[i] - trailingMiddle);
            periodTotalLower += (tempLower - trailingLower);
            i = i + 1;

            /* The bar that leaves the window on the next step. */
            tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
            if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[trailingIdx]) + fabs(inLow[trailingIdx])) )
            {
               tempReal = 4*(inHigh[trailingIdx]-inLow[trailingIdx])/tempReal;
               trailingUpper = inHigh[trailingIdx]*(1+tempReal);
               trailingLower = inLow[trailingIdx]*(1-tempReal);
            }
            else
            {
               trailingUpper = inHigh[trailingIdx];
               trailingLower = inLow[trailingIdx];
            }
            trailingMiddle = inClose[trailingIdx];
            trailingIdx = trailingIdx + 1;

            outRealUpperBand[outIdx] = periodTotalUpper / (double)optInTimePeriod;
            outRealMiddleBand[outIdx] = periodTotalMiddle / (double)optInTimePeriod;
            outRealLowerBand[outIdx] = periodTotalLower / (double)optInTimePeriod;
            /* A window of one price has all three bands on it (#762): the means of the
             * running sums are a rounding away, which would leave the price outside.
             */
            if( TA_UNLIKELY(nbFlat > 0) )
            {
               if( tempUpper <= tempLower )
               {
                  flatTotal = tempUpper * (double)optInTimePeriod;
                  if( fabs(periodTotalUpper-flatTotal) + fabs(periodTotalMiddle-flatTotal) + fabs(periodTotalLower-flatTotal) <= 4e-12*fabs(flatTotal) )
                  {
                     outRealUpperBand[outIdx] = tempUpper;
                     outRealMiddleBand[outIdx] = tempUpper;
                     outRealLowerBand[outIdx] = tempUpper;
                  }
               }
            }
            outIdx = outIdx + 1;
         }
      }

      /* sma.c's re-sum of the window each total covers, in the stream's
       * order. The oldest bar comes from the trailing values: at an output
       * aliasing an input its slot is overwritten.
       */
      if( i <= endIdx )
      {
         u0 = 0.0;
         u1 = 0.0;
         u2 = 0.0;
         u3 = trailingUpper;
         m0 = 0.0;
         m1 = 0.0;
         m2 = 0.0;
         m3 = trailingMiddle;
         l0 = 0.0;
         l1 = 0.0;
         l2 = 0.0;
         l3 = trailingLower;
         for( j = i - lookbackTotal; j < i; j++ )
         {
            tempReal = inHigh[j] + inLow[j];
            if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[j]) + fabs(inLow[j])) )
            {
               tempReal = 4*(inHigh[j]-inLow[j])/tempReal;
               tempUpper = inHigh[j]*(1+tempReal);
               tempLower = inLow[j]*(1-tempReal);
            }
            else
            {
               tempUpper = inHigh[j];
               tempLower = inLow[j];
            }
            tempReal = u0 + tempUpper;
            u0 = u1;
            u1 = u2;
            u2 = u3;
            u3 = tempReal;
            tempReal = m0 + inClose[j];
            m0 = m1;
            m1 = m2;
            m2 = m3;
            m3 = tempReal;
            tempReal = l0 + tempLower;
            l0 = l1;
            l1 = l2;
            l2 = l3;
            l3 = tempReal;
         }
         periodTotalUpper = (u0+u1)+(u2+u3);
         periodTotalMiddle = (m0+m1)+(m2+m3);
         periodTotalLower = (l0+l1)+(l2+l3);
         runEndIdx = i + resumInterval - 1;
      }
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* The same body: a stream re-sums by a countdown, not a split loop. The
 * countdown is reset to resumInterval right after a first output written
 * ahead of the loop: any other start leaves the re-sum test, and the re-sum
 * itself, inline in every Update and Peek. The leaving bar is mapped one step
 * early and carried, so Peek never maps it.
 */
/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode accbands_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   double periodTotalUpper;
   double periodTotalMiddle;
   double periodTotalLower;
   double tempUpper;
   double tempLower;
   double trailingUpper;
   double trailingMiddle;
   double trailingLower;
   double tempReal, flatTotal, sumUpper, sumMiddle, sumLower;
   double u0, u1, u2, u3, m0, m1, m2, m3, l0, l1, l2, l3;
   int i, j;
   int outIdx;
   int trailingIdx;
   int lookbackTotal;
   int resumInterval, barsUntilResum;

   lookbackTotal = sma_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   periodTotalUpper = 0.0;
   periodTotalMiddle = 0.0;
   periodTotalLower = 0.0;
   trailingIdx = startIdx - lookbackTotal;

   tempUpper = 0.0;
   tempLower = 0.0;
   i = trailingIdx;
   while( i <= startIdx )
   {
      tempReal = inHigh[i] + inLow[i];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[i]) + fabs(inLow[i])) )
      {
         tempReal = 4*(inHigh[i]-inLow[i])/tempReal;
         tempUpper = inHigh[i]*(1+tempReal);
         tempLower = inLow[i]*(1-tempReal);
      }
      else
      {
         tempUpper = inHigh[i];
         tempLower = inLow[i];
      }
      periodTotalUpper += tempUpper;
      periodTotalLower += tempLower;
      periodTotalMiddle += inClose[i];
      i = i + 1;
   }

   outIdx = 0;
   outRealUpperBand[outIdx] = periodTotalUpper / (double)optInTimePeriod;
   outRealMiddleBand[outIdx] = periodTotalMiddle / (double)optInTimePeriod;
   outRealLowerBand[outIdx] = periodTotalLower / (double)optInTimePeriod;
   if( tempUpper <= tempLower )
   {
      flatTotal = tempUpper * (double)optInTimePeriod;
      if( fabs(periodTotalUpper-flatTotal) + fabs(periodTotalMiddle-flatTotal) + fabs(periodTotalLower-flatTotal) <= 4e-12*fabs(flatTotal) )
      {
         outRealUpperBand[outIdx] = tempUpper;
         outRealMiddleBand[outIdx] = tempUpper;
         outRealLowerBand[outIdx] = tempUpper;
      }
   }
   outIdx++;
   tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
   if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[trailingIdx]) + fabs(inLow[trailingIdx])) )
   {
      tempReal = 4*(inHigh[trailingIdx]-inLow[trailingIdx])/tempReal;
      trailingUpper = inHigh[trailingIdx]*(1+tempReal);
      trailingLower = inLow[trailingIdx]*(1-tempReal);
   }
   else
   {
      trailingUpper = inHigh[trailingIdx];
      trailingLower = inLow[trailingIdx];
   }
   trailingMiddle = inClose[trailingIdx];
   trailingIdx = trailingIdx + 1;
   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   barsUntilResum = resumInterval;
   while( i <= endIdx )
   {
      barsUntilResum--;
      if( TA_UNLIKELY(barsUntilResum <= 0) )
      {
         barsUntilResum = resumInterval;
         u0 = 0.0;
         u1 = 0.0;
         u2 = 0.0;
         u3 = trailingUpper;
         m0 = 0.0;
         m1 = 0.0;
         m2 = 0.0;
         m3 = trailingMiddle;
         l0 = 0.0;
         l1 = 0.0;
         l2 = 0.0;
         l3 = trailingLower;
         for( j = i - lookbackTotal; j < i; j++ )
         {
            tempReal = inHigh[j] + inLow[j];
            if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[j]) + fabs(inLow[j])) )
            {
               tempReal = 4*(inHigh[j]-inLow[j])/tempReal;
               tempUpper = inHigh[j]*(1+tempReal);
               tempLower = inLow[j]*(1-tempReal);
            }
            else
            {
               tempUpper = inHigh[j];
               tempLower = inLow[j];
            }
            tempReal = u0 + tempUpper;
            u0 = u1;
            u1 = u2;
            u2 = u3;
            u3 = tempReal;
            tempReal = m0 + inClose[j];
            m0 = m1;
            m1 = m2;
            m2 = m3;
            m3 = tempReal;
            tempReal = l0 + tempLower;
            l0 = l1;
            l1 = l2;
            l2 = l3;
            l3 = tempReal;
         }
         periodTotalUpper = (u0+u1)+(u2+u3);
         periodTotalMiddle = (m0+m1)+(m2+m3);
         periodTotalLower = (l0+l1)+(l2+l3);
      }
      tempReal = inHigh[i] + inLow[i];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[i]) + fabs(inLow[i])) )
      {
         tempReal = 4*(inHigh[i]-inLow[i])/tempReal;
         tempUpper = inHigh[i]*(1+tempReal);
         tempLower = inLow[i]*(1-tempReal);
      }
      else
      {
         tempUpper = inHigh[i];
         tempLower = inLow[i];
      }
      sumUpper = periodTotalUpper + (tempUpper - trailingUpper);
      sumMiddle = periodTotalMiddle + (inClose[i] - trailingMiddle);
      sumLower = periodTotalLower + (tempLower - trailingLower);
      periodTotalUpper = sumUpper;
      periodTotalMiddle = sumMiddle;
      periodTotalLower = sumLower;
      i = i + 1;

      tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[trailingIdx]) + fabs(inLow[trailingIdx])) )
      {
         tempReal = 4*(inHigh[trailingIdx]-inLow[trailingIdx])/tempReal;
         trailingUpper = inHigh[trailingIdx]*(1+tempReal);
         trailingLower = inLow[trailingIdx]*(1-tempReal);
      }
      else
      {
         trailingUpper = inHigh[trailingIdx];
         trailingLower = inLow[trailingIdx];
      }
      trailingMiddle = inClose[trailingIdx];
      trailingIdx = trailingIdx + 1;

      outRealUpperBand[outIdx] = sumUpper / (double)optInTimePeriod;
      outRealMiddleBand[outIdx] = sumMiddle / (double)optInTimePeriod;
      outRealLowerBand[outIdx] = sumLower / (double)optInTimePeriod;
      if( TA_UNLIKELY(tempUpper <= tempLower) )
      {
         flatTotal = tempUpper * (double)optInTimePeriod;
         if( fabs(sumUpper-flatTotal) + fabs(sumMiddle-flatTotal) + fabs(sumLower-flatTotal) <= 4e-12*fabs(flatTotal) )
         {
            outRealUpperBand[outIdx] = tempUpper;
            outRealMiddleBand[outIdx] = tempUpper;
            outRealLowerBand[outIdx] = tempUpper;
         }
      }
      outIdx = outIdx + 1;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* ALT1 with the leaving bar mapped at its step, not carried. A carried value
 * is three more state fields each Update writes and the next reads back: in
 * C, gcc reads two of them as one 16-byte load from two 8-byte stores, which
 * defeats store forwarding on every Update.
 */
/* PRAGMA TA_ALT={STREAM,C} */
/* PRAGMA TA_ALT={STREAM,JAVA} */
TA_RetCode accbands_ALT2(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   double periodTotalUpper;
   double periodTotalMiddle;
   double periodTotalLower;
   double tempUpper;
   double tempLower;
   double trailingUpper;
   double trailingLower;
   double tempReal, flatTotal, sumUpper, sumMiddle, sumLower;
   double u0, u1, u2, u3, m0, m1, m2, m3, l0, l1, l2, l3;
   int i, j;
   int outIdx;
   int trailingIdx;
   int lookbackTotal;
   int resumInterval, barsUntilResum;

   lookbackTotal = sma_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   periodTotalUpper = 0.0;
   periodTotalMiddle = 0.0;
   periodTotalLower = 0.0;
   trailingIdx = startIdx - lookbackTotal;

   tempUpper = 0.0;
   tempLower = 0.0;
   i = trailingIdx;
   while( i <= startIdx )
   {
      tempReal = inHigh[i] + inLow[i];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[i]) + fabs(inLow[i])) )
      {
         tempReal = 4*(inHigh[i]-inLow[i])/tempReal;
         tempUpper = inHigh[i]*(1+tempReal);
         tempLower = inLow[i]*(1-tempReal);
      }
      else
      {
         tempUpper = inHigh[i];
         tempLower = inLow[i];
      }
      periodTotalUpper += tempUpper;
      periodTotalLower += tempLower;
      periodTotalMiddle += inClose[i];
      i = i + 1;
   }

   outIdx = 0;
   outRealUpperBand[outIdx] = periodTotalUpper / (double)optInTimePeriod;
   outRealMiddleBand[outIdx] = periodTotalMiddle / (double)optInTimePeriod;
   outRealLowerBand[outIdx] = periodTotalLower / (double)optInTimePeriod;
   if( tempUpper <= tempLower )
   {
      flatTotal = tempUpper * (double)optInTimePeriod;
      if( fabs(periodTotalUpper-flatTotal) + fabs(periodTotalMiddle-flatTotal) + fabs(periodTotalLower-flatTotal) <= 4e-12*fabs(flatTotal) )
      {
         outRealUpperBand[outIdx] = tempUpper;
         outRealMiddleBand[outIdx] = tempUpper;
         outRealLowerBand[outIdx] = tempUpper;
      }
   }
   outIdx++;
   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   barsUntilResum = resumInterval;
   while( i <= endIdx )
   {
      barsUntilResum--;
      if( TA_UNLIKELY(barsUntilResum <= 0) )
      {
         barsUntilResum = resumInterval;
         tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
         if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[trailingIdx]) + fabs(inLow[trailingIdx])) )
         {
            tempReal = 4*(inHigh[trailingIdx]-inLow[trailingIdx])/tempReal;
            u3 = inHigh[trailingIdx]*(1+tempReal);
            l3 = inLow[trailingIdx]*(1-tempReal);
         }
         else
         {
            u3 = inHigh[trailingIdx];
            l3 = inLow[trailingIdx];
         }
         u0 = 0.0;
         u1 = 0.0;
         u2 = 0.0;
         m0 = 0.0;
         m1 = 0.0;
         m2 = 0.0;
         m3 = inClose[trailingIdx];
         l0 = 0.0;
         l1 = 0.0;
         l2 = 0.0;
         for( j = i - lookbackTotal; j < i; j++ )
         {
            tempReal = inHigh[j] + inLow[j];
            if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[j]) + fabs(inLow[j])) )
            {
               tempReal = 4*(inHigh[j]-inLow[j])/tempReal;
               tempUpper = inHigh[j]*(1+tempReal);
               tempLower = inLow[j]*(1-tempReal);
            }
            else
            {
               tempUpper = inHigh[j];
               tempLower = inLow[j];
            }
            tempReal = u0 + tempUpper;
            u0 = u1;
            u1 = u2;
            u2 = u3;
            u3 = tempReal;
            tempReal = m0 + inClose[j];
            m0 = m1;
            m1 = m2;
            m2 = m3;
            m3 = tempReal;
            tempReal = l0 + tempLower;
            l0 = l1;
            l1 = l2;
            l2 = l3;
            l3 = tempReal;
         }
         periodTotalUpper = (u0+u1)+(u2+u3);
         periodTotalMiddle = (m0+m1)+(m2+m3);
         periodTotalLower = (l0+l1)+(l2+l3);
      }
      tempReal = inHigh[i] + inLow[i];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[i]) + fabs(inLow[i])) )
      {
         tempReal = 4*(inHigh[i]-inLow[i])/tempReal;
         tempUpper = inHigh[i]*(1+tempReal);
         tempLower = inLow[i]*(1-tempReal);
      }
      else
      {
         tempUpper = inHigh[i];
         tempLower = inLow[i];
      }
      tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
      if( !TA_IS_ZERO_SCALED(tempReal, fabs(inHigh[trailingIdx]) + fabs(inLow[trailingIdx])) )
      {
         tempReal = 4*(inHigh[trailingIdx]-inLow[trailingIdx])/tempReal;
         trailingUpper = inHigh[trailingIdx]*(1+tempReal);
         trailingLower = inLow[trailingIdx]*(1-tempReal);
      }
      else
      {
         trailingUpper = inHigh[trailingIdx];
         trailingLower = inLow[trailingIdx];
      }
      sumUpper = periodTotalUpper + (tempUpper - trailingUpper);
      sumMiddle = periodTotalMiddle + (inClose[i] - inClose[trailingIdx]);
      sumLower = periodTotalLower + (tempLower - trailingLower);
      periodTotalUpper = sumUpper;
      periodTotalMiddle = sumMiddle;
      periodTotalLower = sumLower;
      i = i + 1;
      trailingIdx = trailingIdx + 1;

      outRealUpperBand[outIdx] = sumUpper / (double)optInTimePeriod;
      outRealMiddleBand[outIdx] = sumMiddle / (double)optInTimePeriod;
      outRealLowerBand[outIdx] = sumLower / (double)optInTimePeriod;
      if( TA_UNLIKELY(tempUpper <= tempLower) )
      {
         flatTotal = tempUpper * (double)optInTimePeriod;
         if( fabs(sumUpper-flatTotal) + fabs(sumMiddle-flatTotal) + fabs(sumLower-flatTotal) <= 4e-12*fabs(flatTotal) )
         {
            outRealUpperBand[outIdx] = tempUpper;
            outRealMiddleBand[outIdx] = tempUpper;
            outRealLowerBand[outIdx] = tempUpper;
         }
      }
      outIdx++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
