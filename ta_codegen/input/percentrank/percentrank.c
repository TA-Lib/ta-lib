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
 *  090426 MF,CC  Initial version (#369).
 *  123126 MF,CC  Java and Go batch: four bars a pass.
 */

int percentrank_lookback(int optInTimePeriod)
{
   return optInTimePeriod;
}

TA_RetCode percentrank(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i, count;
   double current;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = percentrank_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   outIdx = 0;
   today = startIdx;
   while( today <= endIdx )
   {
      current = inReal[today];
      count = 0;
      for( i = optInTimePeriod; i >= 1; i-- )
      {
         if( inReal[today-i] < current )
            count++;
      }

      /* Divide, then scale. (count/N)*100 and 100*count/N are different
       * doubles and the reference implementations round the first way. */
      outReal[outIdx] = ((double)count / (double)optInTimePeriod) * 100.0;

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,GO} */
TA_RetCode percentrank_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i, count;
   int count0, count1, count2, count3;
   double current, value;
   double minus0, minus1, minus2, minus3;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = percentrank_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   outIdx = 0;
   today = startIdx;
   /* 4 bars a pass over the bars their windows share, then the 3 each window
    * has of its own. The sign of `value + minus` is `value < current`: keep
    * `minus` the difference from 0.0, never a negation, whose -0.0 would put a
    * zero below an equal zero.
    * A pass reads its windows before it writes their outputs, and the next pass
    * reads past them, so outReal may alias inReal.
    */
   if( optInTimePeriod >= 4 )
   {
      while( today + 3 <= endIdx )
      {
         minus0 = 0.0 - inReal[today];
         minus1 = 0.0 - inReal[today+1];
         minus2 = 0.0 - inReal[today+2];
         minus3 = 0.0 - inReal[today+3];

         count0 = 0;
         count1 = 0;
         count2 = 0;
         count3 = 0;
         for( i = today - optInTimePeriod + 3; i < today; i++ )
         {
            value = inReal[i];
            count0 += TA_SIGN_BIT( value + minus0 );
            count1 += TA_SIGN_BIT( value + minus1 );
            count2 += TA_SIGN_BIT( value + minus2 );
            count3 += TA_SIGN_BIT( value + minus3 );
         }

         count0 += TA_SIGN_BIT( inReal[today-optInTimePeriod] + minus0 );
         value = inReal[today-optInTimePeriod+1];
         count0 += TA_SIGN_BIT( value + minus0 );
         count1 += TA_SIGN_BIT( value + minus1 );
         value = inReal[today-optInTimePeriod+2];
         count0 += TA_SIGN_BIT( value + minus0 );
         count1 += TA_SIGN_BIT( value + minus1 );
         count2 += TA_SIGN_BIT( value + minus2 );
         value = inReal[today];
         count1 += TA_SIGN_BIT( value + minus1 );
         count2 += TA_SIGN_BIT( value + minus2 );
         count3 += TA_SIGN_BIT( value + minus3 );
         value = inReal[today+1];
         count2 += TA_SIGN_BIT( value + minus2 );
         count3 += TA_SIGN_BIT( value + minus3 );
         count3 += TA_SIGN_BIT( inReal[today+2] + minus3 );

         outReal[outIdx]   = ((double)count0 / (double)optInTimePeriod) * 100.0;
         outReal[outIdx+1] = ((double)count1 / (double)optInTimePeriod) * 100.0;
         outReal[outIdx+2] = ((double)count2 / (double)optInTimePeriod) * 100.0;
         outReal[outIdx+3] = ((double)count3 / (double)optInTimePeriod) * 100.0;

         outIdx += 4;
         today += 4;
      }
   }

   while( today <= endIdx )
   {
      current = inReal[today];
      count = 0;
      for( i = optInTimePeriod; i >= 1; i-- )
      {
         if( inReal[today-i] < current )
            count++;
      }

      /* Divide, then scale: 100*count/N rounds differently. */
      outReal[outIdx] = ((double)count / (double)optInTimePeriod) * 100.0;

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,JAVA} on Zen 4 the sign form is slower there than the base */
TA_RetCode percentrank_ALT2(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, i, count;
   int count0, count1, count2, count3;
   double current, value;
   double current0, current1, current2, current3;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = percentrank_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   outIdx = 0;
   today = startIdx;
   /* 4 bars a pass over the bars their windows share, then the 3 each window
    * has of its own. A pass reads its windows before it writes their outputs,
    * and the next pass reads past them, so outReal may alias inReal.
    */
   if( optInTimePeriod >= 4 )
   {
      while( today + 3 <= endIdx )
      {
         current0 = inReal[today];
         current1 = inReal[today+1];
         current2 = inReal[today+2];
         current3 = inReal[today+3];

         count0 = 0;
         count1 = 0;
         count2 = 0;
         count3 = 0;
         for( i = today - optInTimePeriod + 3; i < today; i++ )
         {
            value = inReal[i];
            count0 += (value < current0) ? 1 : 0;
            count1 += (value < current1) ? 1 : 0;
            count2 += (value < current2) ? 1 : 0;
            count3 += (value < current3) ? 1 : 0;
         }

         count0 += (inReal[today-optInTimePeriod] < current0) ? 1 : 0;
         value = inReal[today-optInTimePeriod+1];
         count0 += (value < current0) ? 1 : 0;
         count1 += (value < current1) ? 1 : 0;
         value = inReal[today-optInTimePeriod+2];
         count0 += (value < current0) ? 1 : 0;
         count1 += (value < current1) ? 1 : 0;
         count2 += (value < current2) ? 1 : 0;
         value = inReal[today];
         count1 += (value < current1) ? 1 : 0;
         count2 += (value < current2) ? 1 : 0;
         count3 += (value < current3) ? 1 : 0;
         value = inReal[today+1];
         count2 += (value < current2) ? 1 : 0;
         count3 += (value < current3) ? 1 : 0;
         count3 += (inReal[today+2] < current3) ? 1 : 0;

         outReal[outIdx]   = ((double)count0 / (double)optInTimePeriod) * 100.0;
         outReal[outIdx+1] = ((double)count1 / (double)optInTimePeriod) * 100.0;
         outReal[outIdx+2] = ((double)count2 / (double)optInTimePeriod) * 100.0;
         outReal[outIdx+3] = ((double)count3 / (double)optInTimePeriod) * 100.0;

         outIdx += 4;
         today += 4;
      }
   }

   while( today <= endIdx )
   {
      current = inReal[today];
      count = 0;
      for( i = optInTimePeriod; i >= 1; i-- )
      {
         if( inReal[today-i] < current )
            count++;
      }

      /* Divide, then scale: 100*count/N rounds differently. */
      outReal[outIdx] = ((double)count / (double)optInTimePeriod) * 100.0;

      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
