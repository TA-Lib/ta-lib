/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  072026 MF,CC  First version (#131).
 *  080926 MF,CC  Allow period of 1. Just copy input into output.
 *  092526 MF,CC  #446 exact zero sums on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero count.
 *  102326 MF,CC  #554 rare reset.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 *
 */

int vwma_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode vwma(int startIdx, int endIdx,
   const double inReal[],
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sumPV;
   double sumV;
   double tempReal;
   double trailingPV;
   double trailingVolume;
   size_t i;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;
   size_t j;
   size_t runEndIdx;
   size_t resumInterval;
   double t0, t1, t2, t3;
   double u0, u1, u2, u3;
   int zeroCount;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = (size_t)(optInTimePeriod-1);

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* No smoothing at period of 1: the output is a copy of the input
    * (same convention as TA_MA for every MAType). Explicit because
    * (P*V)/V round-trips only ~97% of the time in IEEE double, and
    * because a lone zero volume must give the price, not NaN.
    */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx = startIdx;
      outIdx = 0;
      i = startIdx;
      while( i <= (size_t)endIdx )
         outReal[outIdx++] = inReal[i++];
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   /* Add-up the initial period, except for the last value.
    *
    * The price*volume product is kept in its own statement so no compiler may
    * contract it into an FMA: that would make this function disagree with the
    * Rust/Java backends under the cross-language bitwise gate, and with the
    * two-TA_SMA composite reference.
    */
   sumPV = 0.0;
   sumV = 0.0;
   trailingIdx = startIdx - lookbackTotal;

   /* Zero-volume bars in the window. Once they fill it both sums are exactly
    * zero, where add-then-subtract would leave the rounding residue of the bars
    * that departed, of either sign. The test is fabs(v) <= 0.0 rather than
    * == 0.0: the same result, NaN included, from one flag instead of two.
    */
   zeroCount = 0;

   i = trailingIdx;
   if( optInTimePeriod > 1 )
   {
      while( i < startIdx ) {
         tempReal = inReal[i] * inVolume[i];
         sumPV += tempReal;
         sumV += inVolume[i];
         zeroCount += fabs(inVolume[i]) <= 0.0 ? 1 : 0;
         i = i + 1;
      }
   }

   /* Proceed with the calculation for the requested range.
    * Note that this algorithm allows the inReal and
    * outReal to be the same buffer.
    *
    * Up to the first dead window, sma.c's running-sum order is what makes
    * this bit-identical to SMA(inReal*inVolume)/SMA(inVolume). The leaving
    * values start at 0.0, so the first step is the exact add that ends
    * sma.c's seed.
    */
   trailingPV = 0.0;
   trailingVolume = 0.0;
   outIdx = 0;
   resumInterval = 4096;
   while( resumInterval < 32 * (size_t)optInTimePeriod )
      resumInterval <<= 1;
   runEndIdx = startIdx + resumInterval - 1;
   while( i <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;
      while( i <= runEndIdx )
      {
         tempReal = inReal[i] * inVolume[i];
         sumPV += (tempReal - trailingPV);
         sumV += (inVolume[i] - trailingVolume);
         zeroCount += fabs(inVolume[i]) <= 0.0 ? 1 : 0;
         i = i + 1;

         /* Read the trailing values before writing the output, since the caller
          * may pass the same buffer for an input and the output.
          */
         trailingVolume = inVolume[trailingIdx];
         trailingPV = inReal[trailingIdx] * trailingVolume;

         /* Each branch writes its own output: a branch that only zeroes the sums
          * is if-converted into a mask on their dependency chain, hint or not.
          */
         if( TA_UNLIKELY(zeroCount >= optInTimePeriod) )
         {
            /* Zero only the sums: the departing bar still leaves through
             * trailingPV on the next step, and a non-finite price times its zero
             * volume is NaN, not zero.
             */
            sumPV = 0.0;
            sumV = 0.0;
            outReal[outIdx] = (sumPV / (double)optInTimePeriod) / (sumV / (double)optInTimePeriod);
         }
         else
         {
            outReal[outIdx] = (sumPV / (double)optInTimePeriod) / (sumV / (double)optInTimePeriod);
         }
         zeroCount -= fabs(trailingVolume) <= 0.0 ? 1 : 0;

         trailingIdx = trailingIdx + 1;
         outIdx = outIdx + 1;
      }

      /* sma.c's re-sum of each sum's previous window, in its order. */
      if( i <= endIdx )
      {
         t0 = trailingPV;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - lookbackTotal;
         while( j + 3 < i )
         {
            tempReal = inReal[j] * inVolume[j];
            t1 += tempReal;
            tempReal = inReal[j + 1] * inVolume[j + 1];
            t2 += tempReal;
            tempReal = inReal[j + 2] * inVolume[j + 2];
            t3 += tempReal;
            tempReal = inReal[j + 3] * inVolume[j + 3];
            t0 += tempReal;
            j += 4;
         }
         if( j < i )
         {
            tempReal = inReal[j] * inVolume[j];
            t1 += tempReal;
         }
         if( j + 1 < i )
         {
            tempReal = inReal[j + 1] * inVolume[j + 1];
            t2 += tempReal;
         }
         if( j + 2 < i )
         {
            tempReal = inReal[j + 2] * inVolume[j + 2];
            t3 += tempReal;
         }
         for( j = (size_t)optInTimePeriod & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumPV = (t0+t1)+(t2+t3);
         u0 = trailingVolume;
         u1 = 0.0;
         u2 = 0.0;
         u3 = 0.0;
         j = i - lookbackTotal;
         while( j + 3 < i )
         {
            u1 += inVolume[j];
            u2 += inVolume[j + 1];
            u3 += inVolume[j + 2];
            u0 += inVolume[j + 3];
            j += 4;
         }
         if( j < i )
            u1 += inVolume[j];
         if( j + 1 < i )
            u2 += inVolume[j + 1];
         if( j + 2 < i )
            u3 += inVolume[j + 2];
         for( j = (size_t)optInTimePeriod & 3; j > 0; j-- )
         {
            tempReal = u0;
            u0 = u1;
            u1 = u2;
            u2 = u3;
            u3 = tempReal;
         }
         sumV = (u0+u1)+(u2+u3);
         runEndIdx = i + resumInterval - 1;
      }
   }

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode vwma_ALT1(int startIdx, int endIdx,
   const double inReal[],
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sumPV;
   double sumV;
   double tempReal;
   double pv, pvSum, vSum;
   double trailingPV;
   double trailingVolume;
   double t0, t1, t2, t3;
   double u0, u1, u2, u3;
   int i, j;
   int outIdx;
   int trailingIdx;
   int lookbackTotal;
   int zeroCount;
   int resumInterval, barsUntilResum;

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( optInTimePeriod == 1 )
   {
      *outBegIdx = startIdx;
      outIdx = 0;
      i = startIdx;
      while( i <= endIdx )
         outReal[outIdx++] = inReal[i++];
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   sumPV = 0.0;
   sumV = 0.0;
   trailingIdx = startIdx - lookbackTotal;
   zeroCount = 0;

   i = trailingIdx;
   while( i <= startIdx ) {
      tempReal = inReal[i] * inVolume[i];
      sumPV += tempReal;
      sumV += inVolume[i];
      zeroCount += fabs(inVolume[i]) <= 0.0 ? 1 : 0;
      i = i + 1;
   }

   outIdx = 0;
   if( zeroCount >= optInTimePeriod )
   {
      sumPV = 0.0;
      sumV = 0.0;
   }
   outReal[outIdx] = (sumPV / (double)optInTimePeriod) / (sumV / (double)optInTimePeriod);
   outIdx++;
   barsUntilResum = resumInterval;

   /* The batch's steps, the leaving bar read at its step, and its re-sums
    * from the bars before i.
    */
   while( i <= endIdx )
   {
      barsUntilResum--;
      if( TA_UNLIKELY(barsUntilResum <= 0) )
      {
         barsUntilResum = resumInterval;
         t0 = 0.0;
         t1 = 0.0;
         t2 = 0.0;
         t3 = inReal[trailingIdx] * inVolume[trailingIdx];
         u0 = 0.0;
         u1 = 0.0;
         u2 = 0.0;
         u3 = inVolume[trailingIdx];
         for( j = i - (optInTimePeriod - 1); j < i; j++ ) {
            pv = inReal[j] * inVolume[j];
            tempReal = t0 + pv;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
            tempReal = u0 + inVolume[j];
            u0 = u1;
            u1 = u2;
            u2 = u3;
            u3 = tempReal;
         }
         sumPV = (t0+t1)+(t2+t3);
         sumV = (u0+u1)+(u2+u3);
      }
      trailingVolume = inVolume[trailingIdx];
      trailingPV = inReal[trailingIdx] * trailingVolume;
      trailingIdx = trailingIdx + 1;
      tempReal = inReal[i] * inVolume[i];
      pvSum = sumPV + (tempReal - trailingPV);
      vSum = sumV + (inVolume[i] - trailingVolume);
      sumPV = pvSum;
      sumV = vSum;
      zeroCount += fabs(inVolume[i]) <= 0.0 ? 1 : 0;
      zeroCount -= fabs(trailingVolume) <= 0.0 ? 1 : 0;
      i = i + 1;
      if( TA_UNLIKELY(zeroCount >= optInTimePeriod) )
      {
         sumPV = 0.0;
         sumV = 0.0;
         pvSum = 0.0;
         vSum = 0.0;
         outReal[outIdx] = (pvSum / (double)optInTimePeriod) / (vSum / (double)optInTimePeriod);
      }
      else
      {
         outReal[outIdx] = (pvSum / (double)optInTimePeriod) / (vSum / (double)optInTimePeriod);
      }
      outIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
