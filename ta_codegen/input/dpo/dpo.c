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
 *  090426 MF,CC  Initial version (#363).
 *  100126 MF,CC  Display shift (#489).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

int dpo_lookback(int optInTimePeriod)
{
   /* The max is load-bearing, not cosmetic. The displaced read reaches back
    * optInTimePeriod/2+1 bars, which exceeds the moving average's own
    * optInTimePeriod-1 at a period of 2, and a bare optInTimePeriod-1 would
    * then read inReal[-1].
    */
   return max( optInTimePeriod - 1, optInTimePeriod / 2 + 1 );
}

int dpo_display_shift(int optInTimePeriod, int outputIdx)
{
   /* The value computed at a bar detrends the price this many bars back,
    * which is where a chart draws it.
    */
   return -( optInTimePeriod / 2 + 1 );
}

TA_RetCode dpo(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double periodTotal, trailingValue, dispVal, tempReal;
   double t0, t1, t2, t3;
   int i, j, outIdx, trailingIdx, dispIdx, lookbackTotal, smaLookback;
   int runEndIdx, resumInterval;

   /* The running sum, its re-sum and the divide follow
    * ta_codegen/input/sma/sma.c, so every output is bit-for-bit a TA_SMA
    * anchored at the same startIdx: the composite differential in test_dpo.c
    * is a memcmp. The leaving value starts at 0.0, so the first step is the
    * exact add that ends sma.c's seed.
    */

   lookbackTotal = dpo_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   smaLookback = optInTimePeriod - 1;
   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - smaLookback;
   dispIdx = startIdx - (optInTimePeriod / 2 + 1);

   i = trailingIdx;
   while( i < startIdx )
   {
      periodTotal += inReal[i];
      i = i + 1;
   }

   trailingValue = 0.0;
   outIdx = 0;
   runEndIdx = startIdx + resumInterval - 1;
   while( i <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;
      trailingIdx = i - smaLookback;
      while( i <= runEndIdx )
      {
         periodTotal += (inReal[i] - trailingValue);
         i = i + 1;
         trailingValue = inReal[trailingIdx];
         trailingIdx = trailingIdx + 1;

         /* Both reads precede the store. Either cursor can EQUAL outIdx -- the
          * displaced one whenever startIdx equals the displacement, the trailing
          * one whenever startIdx sits at the lookback -- so a store hoisted above
          * them would read back what it had just overwritten when the caller
          * aliases outReal over inReal.
          */
         dispVal = inReal[dispIdx];
         dispIdx = dispIdx + 1;

         outReal[outIdx] = dispVal - periodTotal / (double)optInTimePeriod;
         outIdx = outIdx + 1;
      }

      /* sma.c's re-sum of the previous window, in its order. */
      if( i <= endIdx )
      {
         t0 = trailingValue;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - smaLookback;
         while( j + 3 < i )
         {
            t1 += inReal[j];
            t2 += inReal[j + 1];
            t3 += inReal[j + 2];
            t0 += inReal[j + 3];
            j += 4;
         }
         if( j < i )
            t1 += inReal[j];
         if( j + 1 < i )
            t2 += inReal[j + 1];
         if( j + 2 < i )
            t3 += inReal[j + 2];
         for( j = optInTimePeriod & 3; j > 0; j-- )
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

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode dpo_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double periodTotal, sum, tempReal;
   double t0, t1, t2, t3;
   int i, j, outIdx, trailingIdx, dispIdx, lookbackTotal, smaLookback;
   int resumInterval, barsUntilResum;

   lookbackTotal = dpo_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   smaLookback = optInTimePeriod - 1;
   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - smaLookback;
   dispIdx = startIdx - (optInTimePeriod / 2 + 1);

   i = trailingIdx;
   while( i <= startIdx )
   {
      periodTotal += inReal[i];
      i = i + 1;
   }

   outIdx = 0;
   outReal[outIdx] = inReal[dispIdx] - periodTotal / (double)optInTimePeriod;
   dispIdx++;
   outIdx++;
   barsUntilResum = resumInterval;

   /* sma.c's stream: the leaving value read at its step, the re-sum from the
    * bars before i.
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
         t3 = inReal[trailingIdx];
         for( j = i - smaLookback; j < i; j++ ) {
            tempReal = t0 + inReal[j];
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         periodTotal = (t0+t1)+(t2+t3);
      }
      sum = periodTotal + (inReal[i] - inReal[trailingIdx]);
      periodTotal = sum;
      i = i + 1;
      trailingIdx = trailingIdx + 1;
      outReal[outIdx] = inReal[dispIdx] - sum / (double)optInTimePeriod;
      dispIdx++;
      outIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
