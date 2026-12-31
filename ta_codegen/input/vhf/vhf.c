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
 *  090426 MF,CC  Initial version (#346).
 *  123126 MF,CC  Batch takes each change once for four bars.
 */

int vhf_lookback(int optInTimePeriod)
{
   return optInTimePeriod;
}

TA_RetCode vhf(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i;
   double highest, lowest, sumChange, prev, tempReal;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = vhf_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   outIdx = 0;
   today = startIdx;
   while( today <= endIdx )
   {
      /* The two windows are NOT co-terminal: the extrema span the
       * optInTimePeriod newest closes, while the optInTimePeriod changes reach
       * one bar further back. That is what makes the lookback optInTimePeriod
       * rather than optInTimePeriod-1.
       */
      highest = inReal[today];
      lowest = highest;
      prev = highest;
      sumChange = 0.0;
      for( i = optInTimePeriod; i >= 0; i-- )
      {
         tempReal = inReal[today-i];
         if( i < optInTimePeriod )
         {
            sumChange += fabs( tempReal - prev );
            if( tempReal > highest )
               highest = tempReal;
            if( tempReal < lowest )
               lowest = tempReal;
         }
         prev = tempReal;
      }

      /* A fresh sum of non-negative magnitudes is exactly zero only on an
       * exactly flat window, which forces highest-lowest to zero too. Guard on
       * exact zero, never an epsilon band: a band carries the quote unit and
       * zeroes the filter for anything priced under it (issue #253).
       */
      if( sumChange > 0.0 )
         outReal[outIdx] = (highest - lowest) / sumChange;
      else
         outReal[outIdx] = 0.0;

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} */
TA_RetCode vhf_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i, b;
   double highest, lowest, sumChange, prev, tempReal;
   double x0, x1, x2, d0, d1, d2, sum0, sum1, sum2, sum3;
   double high0, high1, high2, low0, low1, low2;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = vhf_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   outIdx = 0;
   today = startIdx;
   /* 4 bars a pass. Each change their windows share is taken once and added to
    * all 4 sums oldest first, as the base adds it: the same bits. From period 4
    * on, today is always a shared bar. A pass reads its windows before it writes
    * their outputs, and the next pass reads past them, so outReal may alias
    * inReal.
    */
   if( optInTimePeriod >= 4 )
   {
      while( today + 3 <= endIdx )
      {
         b = today - optInTimePeriod + 1;
         x0 = inReal[b];
         x1 = inReal[b+1];
         x2 = inReal[b+2];
         d0 = fabs( x0 - inReal[b-1] );
         d1 = fabs( x1 - x0 );
         d2 = fabs( x2 - x1 );
         sum0 = d0 + d1 + d2;
         sum1 = d1 + d2;
         sum2 = d2;
         sum3 = 0.0;
         prev = x2;
         highest = inReal[today];
         lowest = highest;
         for( i = b + 3; i <= today; i++ )
         {
            tempReal = inReal[i];
            d0 = fabs( tempReal - prev );
            prev = tempReal;
            sum0 += d0;
            sum1 += d0;
            sum2 += d0;
            sum3 += d0;
            if( tempReal > highest )
               highest = tempReal;
            if( tempReal < lowest )
               lowest = tempReal;
         }

         /* Window k drops the k oldest bars and gains the k newest. */
         high2 = x2 > highest ? x2 : highest;
         low2 = x2 < lowest ? x2 : lowest;
         high1 = x1 > high2 ? x1 : high2;
         low1 = x1 < low2 ? x1 : low2;
         high0 = x0 > high1 ? x0 : high1;
         low0 = x0 < low1 ? x0 : low1;

         tempReal = inReal[today+1];
         d0 = fabs( tempReal - prev );
         prev = tempReal;
         sum1 += d0;
         sum2 += d0;
         sum3 += d0;
         if( tempReal > high1 )
            high1 = tempReal;
         if( tempReal < low1 )
            low1 = tempReal;
         if( tempReal > high2 )
            high2 = tempReal;
         if( tempReal < low2 )
            low2 = tempReal;
         if( tempReal > highest )
            highest = tempReal;
         if( tempReal < lowest )
            lowest = tempReal;

         tempReal = inReal[today+2];
         d0 = fabs( tempReal - prev );
         prev = tempReal;
         sum2 += d0;
         sum3 += d0;
         if( tempReal > high2 )
            high2 = tempReal;
         if( tempReal < low2 )
            low2 = tempReal;
         if( tempReal > highest )
            highest = tempReal;
         if( tempReal < lowest )
            lowest = tempReal;

         tempReal = inReal[today+3];
         d0 = fabs( tempReal - prev );
         prev = tempReal;
         sum3 += d0;
         if( tempReal > highest )
            highest = tempReal;
         if( tempReal < lowest )
            lowest = tempReal;

         if( sum0 > 0.0 )
            outReal[outIdx] = (high0 - low0) / sum0;
         else
            outReal[outIdx] = 0.0;
         if( sum1 > 0.0 )
            outReal[outIdx+1] = (high1 - low1) / sum1;
         else
            outReal[outIdx+1] = 0.0;
         if( sum2 > 0.0 )
            outReal[outIdx+2] = (high2 - low2) / sum2;
         else
            outReal[outIdx+2] = 0.0;
         if( sum3 > 0.0 )
            outReal[outIdx+3] = (highest - lowest) / sum3;
         else
            outReal[outIdx+3] = 0.0;

         outIdx += 4;
         today += 4;
      }
   }

   while( today <= endIdx )
   {
      /* The two windows are NOT co-terminal: the extrema span the
       * optInTimePeriod newest closes, while the optInTimePeriod changes reach
       * one bar further back. That is what makes the lookback optInTimePeriod
       * rather than optInTimePeriod-1.
       */
      highest = inReal[today];
      lowest = highest;
      prev = highest;
      sumChange = 0.0;
      for( i = optInTimePeriod; i >= 0; i-- )
      {
         tempReal = inReal[today-i];
         if( i < optInTimePeriod )
         {
            sumChange += fabs( tempReal - prev );
            if( tempReal > highest )
               highest = tempReal;
            if( tempReal < lowest )
               lowest = tempReal;
         }
         prev = tempReal;
      }

      /* A fresh sum of non-negative magnitudes is exactly zero only on an
       * exactly flat window, which forces highest-lowest to zero too. Guard on
       * exact zero, never an epsilon band: a band carries the quote unit and
       * zeroes the filter for anything priced under it (issue #253).
       */
      if( sumChange > 0.0 )
         outReal[outIdx] = (highest - lowest) / sumChange;
      else
         outReal[outIdx] = 0.0;

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
