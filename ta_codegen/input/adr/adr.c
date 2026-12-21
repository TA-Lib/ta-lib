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
 *  090426 MF,CC  Initial version (#367).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Stream alternate reads the leaving value at its step (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC  Stream divides by the period converted once (#690).
 */

int adr_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode adr(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double periodTotal;
   double trailingValue;
   size_t i;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;
   size_t j;
   size_t runEndIdx;
   size_t resumInterval;
   double tempReal;
   double t0, t1, t2, t3;

   /* This is the arithmetic of ta_codegen/input/sma/sma.c with inReal[x]
    * replaced by (inHigh[x] - inLow[x]): the same running-sum order, the same
    * read-before-write of the trailing term, the same copy at period 1, and
    * the same divide by the period. The leaving value starts at 0.0, so the
    * first step is the exact add that ends sma.c's seed. Keeping the
    * arithmetic identical is what makes the composed reference in test_adr.c
    * -- TA_SUB followed by TA_SMA -- bit-exact rather than merely close.
    *
    * In particular the last statement divides; it does NOT multiply by a
    * precomputed 1/period, which would cost up to one ULP against TA_SMA and
    * silently downgrade that memcmp into a tolerance argument.
    *
    * Averaging the ranges is not the same computation as differencing two
    * averages: SMA(high) - SMA(low) is algebraically equal but subtracts two
    * price-magnitude means to reach a range-magnitude answer, so it inherits
    * the larger scale's rounding.
    */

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

   /* The running total below is not a bit copy of the range at period 1. */
   if( optInTimePeriod == 1 )
   {
      i = startIdx;
      outIdx = 0;
      while( i <= endIdx )
      {
         outReal[outIdx] = inHigh[i] - inLow[i];
         i++;
         outIdx++;
      }
   }
   else
   {
      /* Add-up the initial period, except for the last value. */
      periodTotal = 0.0;
      trailingIdx = startIdx - lookbackTotal;

      i = trailingIdx;
      while( i < startIdx ) {
         periodTotal += (double)(inHigh[i] - inLow[i]);
         i = i + 1;
      }

      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows outReal to be the same
       * buffer as either input.
       */
      trailingValue = 0.0;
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
            periodTotal += ((double)(inHigh[i] - inLow[i]) - trailingValue);
            i = i + 1;
            trailingValue = (double)(inHigh[trailingIdx] - inLow[trailingIdx]);
            trailingIdx = trailingIdx + 1;
            outReal[outIdx] = periodTotal / (double)optInTimePeriod;
            outIdx = outIdx + 1;
         }

         /* sma.c's re-sum of the previous window, in its order. */
         if( i <= endIdx )
         {
            t0 = trailingValue;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = i - lookbackTotal;
            while( j + 3 < i )
            {
               t1 += (double)(inHigh[j] - inLow[j]);
               t2 += (double)(inHigh[j + 1] - inLow[j + 1]);
               t3 += (double)(inHigh[j + 2] - inLow[j + 2]);
               t0 += (double)(inHigh[j + 3] - inLow[j + 3]);
               j += 4;
            }
            if( j < i )
               t1 += (double)(inHigh[j] - inLow[j]);
            if( j + 1 < i )
               t2 += (double)(inHigh[j + 1] - inLow[j + 1]);
            if( j + 2 < i )
               t3 += (double)(inHigh[j + 2] - inLow[j + 2]);
            for( j = (size_t)optInTimePeriod & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            periodTotal = (t0+t1)+(t2+t3);
            runEndIdx = i + resumInterval - 1;
         }
      }
   }

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* A stream selects at period 1 rather than splitting the loop: the split
 * streams as two modes, which takes the periodic re-sum back onto every Update.
 */
/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode adr_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double periodTotal, sum, range, tempReal;
   double periodReal;
   double t0, t1, t2, t3;
   int i, j;
   int outIdx;
   int trailingIdx;
   int lookbackTotal;
   int resumInterval, barsUntilResum;

   lookbackTotal = optInTimePeriod-1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   periodReal = (double)optInTimePeriod;
   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - lookbackTotal;
   i = trailingIdx;
   while( i <= startIdx ) {
      periodTotal += (double)(inHigh[i] - inLow[i]);
      i = i + 1;
   }

   outIdx = 0;
   range = (double)(inHigh[startIdx] - inLow[startIdx]);
   outReal[outIdx] = (optInTimePeriod == 1) ? range : periodTotal / periodReal;
   outIdx++;
   barsUntilResum = resumInterval;

   /* A stream never runs in place: read the leaving value at its step, and
    * re-sum from the bars before i.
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
         t3 = (double)(inHigh[trailingIdx] - inLow[trailingIdx]);
         for( j = i - lookbackTotal; j < i; j++ ) {
            tempReal = t0 + (double)(inHigh[j] - inLow[j]);
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         periodTotal = (t0+t1)+(t2+t3);
      }
      range = (double)(inHigh[i] - inLow[i]);
      sum = periodTotal + (range - (double)(inHigh[trailingIdx] - inLow[trailingIdx]));
      periodTotal = sum;
      i = i + 1;
      trailingIdx = trailingIdx + 1;
      outReal[outIdx] = (optInTimePeriod == 1) ? range : sum / periodReal;
      outIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
