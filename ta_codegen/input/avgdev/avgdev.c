/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AB       Anatoliy Belsky
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090812 AB     Initial Version
 *  111726 MF,CC  Bind the window mean once per bar, before the deviation loop.
 *  122926 MF,CC  #780 Batch sums four windows a pass. Bit-identical.
 */

int avgdev_lookback(int optInTimePeriod)
{
   return optInTimePeriod-1;
}

TA_RetCode avgdev(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookback;

   lookback = optInTimePeriod - 1;

   if (startIdx < lookback) {
      startIdx = lookback;
   }
   today = startIdx;

   /* Make sure there is still something to evaluate. */
   if( today > endIdx ) {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Process the initial DM and TR */
   *outBegIdx = today;

   outIdx = 0;

   while (today <= endIdx) {
      double todaySum, todayMean, todayDev;
      int i;

      todaySum = 0.0;
      for (i = 0; i < optInTimePeriod; i++) {
         todaySum += inReal[today-i];
      }

      todayMean = todaySum/optInTimePeriod;
      todayDev = 0.0;
      for (i = 0; i < optInTimePeriod; i++) {
         todayDev += fabs(inReal[today-i] - todayMean);
      }
      outReal[outIdx] = todayDev/optInTimePeriod;

      outIdx++;
      today++;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} four bars a pass, each summing its window in the base's order: the same bits */
TA_RetCode avgdev_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookback, oldest, i, b;
   double v, periodReal, s0, s1, s2, s3, m0, m1, m2, m3;

   lookback = optInTimePeriod - 1;

   if( startIdx < lookback )
      startIdx = lookback;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   periodReal = (double)optInTimePeriod;
   outIdx = 0;
   today = startIdx;

   /* 4 bars per pass, each with its own sums taken in the same order as the
    * base, newest bar first: the same bits. The 4 windows share all but 3 bars
    * at each end, and the shared bars are read once: indexed per window, gcc
    * carries the loads between iterations and loses the vectors.
    * Every window of a pass is read before any of its outputs is written, so
    * outReal may alias inReal.
    */
   while( optInTimePeriod >= 4 && today + 3 <= endIdx )
   {
      oldest = today - lookback + 3;
      s0 = 0.0;
      s1 = 0.0;
      s2 = 0.0;
      s3 = 0.0;
      s1 += inReal[today+1];
      s2 += inReal[today+2];
      s2 += inReal[today+1];
      s3 += inReal[today+3];
      s3 += inReal[today+2];
      s3 += inReal[today+1];
      for( b = today; b >= oldest; b-- )
      {
         v = inReal[b];
         s0 += v;
         s1 += v;
         s2 += v;
         s3 += v;
      }
      s0 += inReal[oldest-1];
      s0 += inReal[oldest-2];
      s0 += inReal[oldest-3];
      s1 += inReal[oldest-1];
      s1 += inReal[oldest-2];
      s2 += inReal[oldest-1];
      m0 = s0/periodReal;
      m1 = s1/periodReal;
      m2 = s2/periodReal;
      m3 = s3/periodReal;
      s0 = 0.0;
      s1 = 0.0;
      s2 = 0.0;
      s3 = 0.0;
      s1 += fabs(inReal[today+1] - m1);
      s2 += fabs(inReal[today+2] - m2);
      s2 += fabs(inReal[today+1] - m2);
      s3 += fabs(inReal[today+3] - m3);
      s3 += fabs(inReal[today+2] - m3);
      s3 += fabs(inReal[today+1] - m3);
      for( b = today; b >= oldest; b-- )
      {
         v = inReal[b];
         s0 += fabs(v - m0);
         s1 += fabs(v - m1);
         s2 += fabs(v - m2);
         s3 += fabs(v - m3);
      }
      s0 += fabs(inReal[oldest-1] - m0);
      s0 += fabs(inReal[oldest-2] - m0);
      s0 += fabs(inReal[oldest-3] - m0);
      s1 += fabs(inReal[oldest-1] - m1);
      s1 += fabs(inReal[oldest-2] - m1);
      s2 += fabs(inReal[oldest-1] - m2);
      outReal[outIdx] = s0/periodReal;
      outReal[outIdx+1] = s1/periodReal;
      outReal[outIdx+2] = s2/periodReal;
      outReal[outIdx+3] = s3/periodReal;
      outIdx += 4;
      today += 4;
   }

   while( today <= endIdx )
   {
      s0 = 0.0;
      for( i = 0; i < optInTimePeriod; i++ )
         s0 += inReal[today-i];
      m0 = s0/periodReal;
      s0 = 0.0;
      for( i = 0; i < optInTimePeriod; i++ )
         s0 += fabs(inReal[today-i] - m0);
      outReal[outIdx] = s0/periodReal;
      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,RUST} the windows as four adjacent loads: LLVM makes vectors of them, gcc does not */
TA_RetCode avgdev_ALT2(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookback, i;
   double periodReal, s0, s1, s2, s3, m0, m1, m2, m3;

   lookback = optInTimePeriod - 1;

   if( startIdx < lookback )
      startIdx = lookback;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   periodReal = (double)optInTimePeriod;
   outIdx = 0;
   today = startIdx;

   /* 4 bars per pass, each with its own sums taken in the same order as the
    * base: the same bits. Every window of a pass is read before any of its
    * outputs is written, so outReal may alias inReal.
    */
   while( today + 3 <= endIdx )
   {
      s0 = 0.0;
      s1 = 0.0;
      s2 = 0.0;
      s3 = 0.0;
      for( i = 0; i < optInTimePeriod; i++ )
      {
         s0 += inReal[today-i];
         s1 += inReal[today-i+1];
         s2 += inReal[today-i+2];
         s3 += inReal[today-i+3];
      }
      m0 = s0/periodReal;
      m1 = s1/periodReal;
      m2 = s2/periodReal;
      m3 = s3/periodReal;
      s0 = 0.0;
      s1 = 0.0;
      s2 = 0.0;
      s3 = 0.0;
      for( i = 0; i < optInTimePeriod; i++ )
      {
         s0 += fabs(inReal[today-i] - m0);
         s1 += fabs(inReal[today-i+1] - m1);
         s2 += fabs(inReal[today-i+2] - m2);
         s3 += fabs(inReal[today-i+3] - m3);
      }
      outReal[outIdx] = s0/periodReal;
      outReal[outIdx+1] = s1/periodReal;
      outReal[outIdx+2] = s2/periodReal;
      outReal[outIdx+3] = s3/periodReal;
      outIdx += 4;
      today += 4;
   }

   while( today <= endIdx )
   {
      s0 = 0.0;
      for( i = 0; i < optInTimePeriod; i++ )
         s0 += inReal[today-i];
      m0 = s0/periodReal;
      s0 = 0.0;
      for( i = 0; i < optInTimePeriod; i++ )
         s0 += fabs(inReal[today-i] - m0);
      outReal[outIdx] = s0/periodReal;
      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
