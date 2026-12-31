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
 *  092926 MF,CC  Initial version (#469).
 *  123126 MF,CC  Batch takes each true range once for four bars.
 */

int choptr_lookback(int optInTimePeriod)
{
   return optInTimePeriod;
}

TA_RetCode choptr(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i;
   double highest, lowest, sumTR, logPeriod;
   double tempHT, tempLT, prevClose, trueHigh, trueLow;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = choptr_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   logPeriod = log10( (double)optInTimePeriod );

   outIdx = 0;
   today = startIdx;
   while( today <= endIdx )
   {
      /* Re-summed oldest to newest every bar, never a running total: a
       * running total leaves a residue on a window of zero true ranges, which
       * the exact guard below would then read as a trend.
       */
      highest = inHigh[today];
      lowest = inLow[today];
      sumTR = 0.0;
      prevClose = 0.0;
      for( i = optInTimePeriod; i >= 0; i-- )
      {
         if( i < optInTimePeriod )
         {
            tempHT = inHigh[today-i];
            tempLT = inLow[today-i];
            trueHigh = tempHT;
            if( prevClose > trueHigh )
               trueHigh = prevClose;
            trueLow = tempLT;
            if( prevClose < trueLow )
               trueLow = prevClose;
            sumTR += trueHigh - trueLow;
            if( trueHigh > highest )
               highest = trueHigh;
            if( trueLow < lowest )
               lowest = trueLow;
         }
         prevClose = inClose[today-i];
      }

      /* The seeds are the raw extrema of today's bar, which its own true
       * high and low always enclose, so they never outrun the true box.
       *
       * Exact test, never an epsilon band (issue #253). Every true range lies
       * inside the box, so a positive sum implies a positive box. Keep the
       * "<=" form: a NaN sum must fall through to the log, not read as 100.
       * Keep the parenthesised quotient: it returns exactly 100 whenever the
       * computed ratio is exactly the period.
       */
      if( sumTR <= 0.0 )
         outReal[outIdx] = 100.0;
      else
         outReal[outIdx] = 100.0 * (log10( sumTR / (highest - lowest) ) / logPeriod);

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} */
TA_RetCode choptr_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i, b;
   double highest, lowest, sumTR, logPeriod;
   double tempHT, tempLT, prevClose, trueHigh, trueLow;
   double tr0, tr1, tr2, hi0, hi1, hi2, lo0, lo1, lo2;
   double sum0, sum1, sum2, sum3, high0, high1, high2, low0, low1, low2;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = choptr_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   logPeriod = log10( (double)optInTimePeriod );

   outIdx = 0;
   today = startIdx;
   /* 4 bars a pass. Each bar their windows share gives one true range, added to
    * all 4 sums oldest first, as the base adds it: the same bits. From period 4
    * on, today is always a shared bar. A pass reads its windows before it writes
    * their outputs, and the next pass reads past them, so outReal may alias an
    * input.
    */
   if( optInTimePeriod >= 4 )
   {
      while( today + 3 <= endIdx )
      {
         b = today - optInTimePeriod + 1;
         prevClose = inClose[b-1];

         tempHT = inHigh[b];
         tempLT = inLow[b];
         trueHigh = tempHT;
         if( prevClose > trueHigh )
            trueHigh = prevClose;
         trueLow = tempLT;
         if( prevClose < trueLow )
            trueLow = prevClose;
         prevClose = inClose[b];
         tr0 = trueHigh - trueLow;
         hi0 = trueHigh;
         lo0 = trueLow;

         tempHT = inHigh[b+1];
         tempLT = inLow[b+1];
         trueHigh = tempHT;
         if( prevClose > trueHigh )
            trueHigh = prevClose;
         trueLow = tempLT;
         if( prevClose < trueLow )
            trueLow = prevClose;
         prevClose = inClose[b+1];
         tr1 = trueHigh - trueLow;
         hi1 = trueHigh;
         lo1 = trueLow;

         tempHT = inHigh[b+2];
         tempLT = inLow[b+2];
         trueHigh = tempHT;
         if( prevClose > trueHigh )
            trueHigh = prevClose;
         trueLow = tempLT;
         if( prevClose < trueLow )
            trueLow = prevClose;
         prevClose = inClose[b+2];
         tr2 = trueHigh - trueLow;
         hi2 = trueHigh;
         lo2 = trueLow;

         sum0 = tr0 + tr1 + tr2;
         sum1 = tr1 + tr2;
         sum2 = tr2;
         sum3 = 0.0;
         highest = inHigh[today];
         lowest = inLow[today];
         for( i = b + 3; i <= today; i++ )
         {
            tempHT = inHigh[i];
            tempLT = inLow[i];
            trueHigh = tempHT;
            if( prevClose > trueHigh )
               trueHigh = prevClose;
            trueLow = tempLT;
            if( prevClose < trueLow )
               trueLow = prevClose;
            prevClose = inClose[i];
            tr0 = trueHigh - trueLow;
            sum0 += tr0;
            sum1 += tr0;
            sum2 += tr0;
            sum3 += tr0;
            if( trueHigh > highest )
               highest = trueHigh;
            if( trueLow < lowest )
               lowest = trueLow;
         }

         /* Window k drops the k oldest bars and gains the k newest. */
         high2 = hi2 > highest ? hi2 : highest;
         low2 = lo2 < lowest ? lo2 : lowest;
         high1 = hi1 > high2 ? hi1 : high2;
         low1 = lo1 < low2 ? lo1 : low2;
         high0 = hi0 > high1 ? hi0 : high1;
         low0 = lo0 < low1 ? lo0 : low1;

         tempHT = inHigh[today+1];
         tempLT = inLow[today+1];
         trueHigh = tempHT;
         if( prevClose > trueHigh )
            trueHigh = prevClose;
         trueLow = tempLT;
         if( prevClose < trueLow )
            trueLow = prevClose;
         prevClose = inClose[today+1];
         tr0 = trueHigh - trueLow;
         sum1 += tr0;
         sum2 += tr0;
         sum3 += tr0;
         if( trueHigh > high1 )
            high1 = trueHigh;
         if( trueLow < low1 )
            low1 = trueLow;
         if( trueHigh > high2 )
            high2 = trueHigh;
         if( trueLow < low2 )
            low2 = trueLow;
         if( trueHigh > highest )
            highest = trueHigh;
         if( trueLow < lowest )
            lowest = trueLow;

         tempHT = inHigh[today+2];
         tempLT = inLow[today+2];
         trueHigh = tempHT;
         if( prevClose > trueHigh )
            trueHigh = prevClose;
         trueLow = tempLT;
         if( prevClose < trueLow )
            trueLow = prevClose;
         prevClose = inClose[today+2];
         tr0 = trueHigh - trueLow;
         sum2 += tr0;
         sum3 += tr0;
         if( trueHigh > high2 )
            high2 = trueHigh;
         if( trueLow < low2 )
            low2 = trueLow;
         if( trueHigh > highest )
            highest = trueHigh;
         if( trueLow < lowest )
            lowest = trueLow;

         tempHT = inHigh[today+3];
         tempLT = inLow[today+3];
         trueHigh = tempHT;
         if( prevClose > trueHigh )
            trueHigh = prevClose;
         trueLow = tempLT;
         if( prevClose < trueLow )
            trueLow = prevClose;
         prevClose = inClose[today+3];
         tr0 = trueHigh - trueLow;
         sum3 += tr0;
         if( trueHigh > highest )
            highest = trueHigh;
         if( trueLow < lowest )
            lowest = trueLow;

         if( sum0 <= 0.0 )
            outReal[outIdx] = 100.0;
         else
            outReal[outIdx] = 100.0 * (log10( sum0 / (high0 - low0) ) / logPeriod);
         if( sum1 <= 0.0 )
            outReal[outIdx+1] = 100.0;
         else
            outReal[outIdx+1] = 100.0 * (log10( sum1 / (high1 - low1) ) / logPeriod);
         if( sum2 <= 0.0 )
            outReal[outIdx+2] = 100.0;
         else
            outReal[outIdx+2] = 100.0 * (log10( sum2 / (high2 - low2) ) / logPeriod);
         if( sum3 <= 0.0 )
            outReal[outIdx+3] = 100.0;
         else
            outReal[outIdx+3] = 100.0 * (log10( sum3 / (highest - lowest) ) / logPeriod);

         outIdx += 4;
         today += 4;
      }
   }

   while( today <= endIdx )
   {
      /* Re-summed oldest to newest every bar, never a running total: a
       * running total leaves a residue on a window of zero true ranges, which
       * the exact guard below would then read as a trend.
       */
      highest = inHigh[today];
      lowest = inLow[today];
      sumTR = 0.0;
      prevClose = 0.0;
      for( i = optInTimePeriod; i >= 0; i-- )
      {
         if( i < optInTimePeriod )
         {
            tempHT = inHigh[today-i];
            tempLT = inLow[today-i];
            trueHigh = tempHT;
            if( prevClose > trueHigh )
               trueHigh = prevClose;
            trueLow = tempLT;
            if( prevClose < trueLow )
               trueLow = prevClose;
            sumTR += trueHigh - trueLow;
            if( trueHigh > highest )
               highest = trueHigh;
            if( trueLow < lowest )
               lowest = trueLow;
         }
         prevClose = inClose[today-i];
      }

      /* The seeds are the raw extrema of today's bar, which its own true
       * high and low always enclose, so they never outrun the true box.
       *
       * Exact test, never an epsilon band (issue #253). Every true range lies
       * inside the box, so a positive sum implies a positive box. Keep the
       * "<=" form: a NaN sum must fall through to the log, not read as 100.
       * Keep the parenthesised quotient: it returns exactly 100 whenever the
       * computed ratio is exactly the period.
       */
      if( sumTR <= 0.0 )
         outReal[outIdx] = 100.0;
      else
         outReal[outIdx] = 100.0 * (log10( sumTR / (highest - lowest) ) / logPeriod);

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
