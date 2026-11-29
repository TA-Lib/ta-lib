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
 *  112826 MF,CC  Initial Version (#628).
 */

int ulcer_roll_lookback(int optInTimePeriod)
{
   return 2*(optInTimePeriod-1);
}

TA_RetCode ulcer_roll(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double value, highest, tmp, drawdown, square, sumSq;
   int outIdx, lookbackTotal, today, highestAge, i, j;

   CIRCBUF_PROLOG(sqDrawdown,double,30);

   lookbackTotal = 2*(optInTimePeriod-1);

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( sqDrawdown, double, optInTimePeriod );

   /* Start on the oldest bar of the first output's window. highestAge counts
    * the bars since the cached high; the value here has the first bar rescan.
    */
   today      = startIdx-(optInTimePeriod-1);
   highestAge = optInTimePeriod-1;
   highest    = 0.0;
   outIdx     = 0;

   while( today <= endIdx )
   {
      value = inReal[today];

      if( highestAge >= optInTimePeriod-1 )
      {
         highest = value;
         highestAge = 0;
         for( i=0; i < optInTimePeriod; i++ )
         {
            tmp = inReal[today-i];
            if( tmp > highest )
            {
               highest = tmp;
               highestAge = i;
            }
         }
      }
      else if( value >= highest )
      {
         highest = value;
         highestAge = 0;
      }
      else
         highestAge++;

      /* A zero high is a bar at its high: no drawdown. */
      square = 0.0;
      if( highest != 0.0 )
      {
         drawdown = (100.0*(value-highest))/highest;
         square = drawdown*drawdown;
      }

      if( today >= startIdx )
      {
         /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
          * in slot order, makes the last bit of a value depend on startIdx.
          * The slot about to be stored is outside the window, so the sum
          * goes around it and ends on the new square.
          */
         sumSq = 0.0;
         for( j=sqDrawdown_Idx+1; j < optInTimePeriod; j++ )
            sumSq += sqDrawdown[j];
         for( j=0; j < sqDrawdown_Idx; j++ )
            sumSq += sqDrawdown[j];
         sumSq += square;
         outReal[outIdx++] = sqrt(sumSq/optInTimePeriod);
      }

      sqDrawdown[sqDrawdown_Idx] = square;
      CIRCBUF_NEXT(sqDrawdown);

      today++;
   }

   CIRCBUF_DESTROY(sqDrawdown);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
