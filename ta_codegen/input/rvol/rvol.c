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
 *  090426 MF,CC  Initial version (#370).
 *  092526 MF,CC  #446 exact zero total on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero count.
 *  102326 MF,CC  #554 rare reset, zero run as a mask, output first.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC  Stream divides by the period converted once (#690).
 */

int rvol_lookback(int optInTimePeriod)
{
   return optInTimePeriod;
}

TA_RetCode rvol(int startIdx, int endIdx,
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double periodTotal;
   double baseline;
   double todayVolume;
   double trailingVolume;
   size_t i;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;
   double tempReal;
   double t0, t1, t2, t3;
   size_t j;
   size_t runEndIdx;
   size_t resumInterval;
   int nullRun;
   int liveIn;

   /* One bar more than a moving average of the same period: today is excluded
    * from its own baseline.
    */
   lookbackTotal = (size_t)optInTimePeriod;

   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   trailingIdx = startIdx - lookbackTotal;

   /* sma.c's copy at period 1. */
   if( optInTimePeriod == 1 )
   {
      i = startIdx;
      outIdx = 0;
      while( i <= endIdx )
      {
         trailingVolume = (double)(inVolume[trailingIdx]);
         trailingIdx = trailingIdx + 1;
         baseline = trailingVolume;
         todayVolume = (double)(inVolume[i]);
         i = i + 1;
         outReal[outIdx] = todayVolume / baseline;
         outIdx = outIdx + 1;
      }
   }
   else
   {
      periodTotal = 0.0;

      /* Consecutive zero-volume bars, ending at the last one added. Once they
       * fill a window the total is exactly zero, where add-then-subtract would
       * leave the rounding residue of the volumes that departed, of either sign.
       * The run advances through a mask: as a select or a product gcc compiles
       * it to a branch that mispredicts on scattered zero volumes. The test is
       * fabs(v) <= 0.0 rather than == 0.0: the same result, NaN included, from
       * one flag instead of two.
       */
      nullRun = 0;
      i = trailingIdx;
      while( i < startIdx ) {
         periodTotal += (double)(inVolume[i]);
         liveIn = fabs(inVolume[i]) <= 0.0 ? 0 : 1;
         nullRun = (nullRun + 1) & (liveIn - 1);
         i = i + 1;
      }

      /* Up to the first dead window, sma.c's running sum and re-sum make each
       * baseline bit-identical to the moving average of the same period at the
       * previous bar; another order differs only in the last ulp, so no
       * tolerance can tell the two apart. Each bar steps the total by the bar
       * before it, so the re-sum lands where sma.c's does, one bar back.
       */
      resumInterval = 4096;
      while( resumInterval < 32 * (size_t)optInTimePeriod )
         resumInterval <<= 1;
      trailingVolume = (double)(inVolume[trailingIdx]);
      trailingIdx = trailingIdx + 1;
      todayVolume = (double)(inVolume[i]);
      i = i + 1;
      outIdx = 0;
      outReal[outIdx] = todayVolume / (periodTotal / (double)optInTimePeriod);
      outIdx = outIdx + 1;
      runEndIdx = startIdx + resumInterval - 1;

      while( i <= endIdx )
      {
         if( runEndIdx > endIdx )
            runEndIdx = endIdx;
         while( i <= runEndIdx )
         {
            periodTotal += (todayVolume - trailingVolume);
            liveIn = fabs(todayVolume) <= 0.0 ? 0 : 1;
            nullRun = (nullRun + 1) & (liveIn - 1);
            if( TA_UNLIKELY(nullRun >= optInTimePeriod) )
               periodTotal = 0.0;

            /* Both reads precede the store: input and output may be one buffer. */
            trailingVolume = (double)(inVolume[trailingIdx]);
            trailingIdx = trailingIdx + 1;
            baseline = periodTotal / (double)optInTimePeriod;
            todayVolume = (double)(inVolume[i]);
            i = i + 1;
            outReal[outIdx] = todayVolume / baseline;
            outIdx = outIdx + 1;
         }

         if( i <= endIdx )
         {
            t0 = trailingVolume;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = (i - 1) - (size_t)(optInTimePeriod - 1);
            while( j + 3 < (i - 1) )
            {
               t1 += (double)(inVolume[j]);
               t2 += (double)(inVolume[j + 1]);
               t3 += (double)(inVolume[j + 2]);
               t0 += (double)(inVolume[j + 3]);
               j += 4;
            }
            if( j < (i - 1) )
               t1 += (double)(inVolume[j]);
            if( j + 1 < (i - 1) )
               t2 += (double)(inVolume[j + 1]);
            if( j + 2 < (i - 1) )
               t3 += (double)(inVolume[j + 2]);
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

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* A stream selects at period 1 rather than splitting the loop: the split
 * streams as two modes, which is slower per Update.
 */
/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode rvol_ALT1(int startIdx, int endIdx,
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double periodTotal;
   double baseline;
   double todayVolume;
   double trailingVolume;
   size_t i;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;
   double tempReal;
   double periodReal;
   double t0, t1, t2, t3;
   int j;
   int resumInterval, barsUntilResum;
   int nullRun;
   int liveIn;

   lookbackTotal = (size_t)optInTimePeriod;

   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   trailingIdx = startIdx - lookbackTotal;
   periodTotal = 0.0;

   nullRun = 0;
   i = trailingIdx;
   while( i < startIdx ) {
      periodTotal += (double)(inVolume[i]);
      liveIn = fabs(inVolume[i]) <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (liveIn - 1);
      i = i + 1;
   }

   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   outIdx = 0;
   periodReal = (double)optInTimePeriod;
   baseline = periodTotal / periodReal;
   trailingVolume = (double)(inVolume[trailingIdx]);
   trailingIdx = trailingIdx + 1;
   baseline = (optInTimePeriod == 1) ? trailingVolume : baseline;
   todayVolume = (double)(inVolume[i]);
   i = i + 1;
   outReal[outIdx] = todayVolume / baseline;
   outIdx++;
   periodTotal += (todayVolume - trailingVolume);
   liveIn = fabs(todayVolume) <= 0.0 ? 0 : 1;
   nullRun = (nullRun + 1) & (liveIn - 1);
   if( nullRun >= optInTimePeriod )
      periodTotal = 0.0;
   barsUntilResum = resumInterval;

   /* The output reads the carried total and the step moves it after, so a
    * peek divides a total no step of its own changed. The re-sum lands where
    * the batch's does: it re-sums the window the previous output divided,
    * from the bar that left it, then takes that output's step again.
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
         t3 = trailingVolume;
         for( j = optInTimePeriod; j >= 2; j-- ) {
            tempReal = t0 + (double)(inVolume[i - j]);
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         tempReal = (t0+t1)+(t2+t3);
         /* Through j: for a plain i - 1 a stream copies every bar into its handle. */
         j = 1;
         tempReal += ((double)(inVolume[i - j]) - trailingVolume);
         if( nullRun >= optInTimePeriod )
            tempReal = 0.0;
         periodTotal = tempReal;
      }
      baseline = periodTotal / periodReal;
      trailingVolume = (double)(inVolume[trailingIdx]);
      trailingIdx = trailingIdx + 1;
      baseline = (optInTimePeriod == 1) ? trailingVolume : baseline;
      todayVolume = (double)(inVolume[i]);
      i = i + 1;
      outReal[outIdx] = todayVolume / baseline;
      outIdx++;
      periodTotal += (todayVolume - trailingVolume);
      liveIn = fabs(todayVolume) <= 0.0 ? 0 : 1;
      nullRun = (nullRun + 1) & (liveIn - 1);
      if( TA_UNLIKELY(nullRun >= optInTimePeriod) )
         periodTotal = 0.0;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
