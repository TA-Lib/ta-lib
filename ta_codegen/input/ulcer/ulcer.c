/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 KM     Initial Version (#627).
 */

int ulcer_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode ulcer(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int lookback, today, outIdx;

   lookback = optInTimePeriod - 1;
   if( startIdx < lookback )
      startIdx = lookback;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   *outBegIdx = startIdx;
   outIdx = 0;
   today = startIdx;

   while( today <= endIdx )
   {
      double peak, value, drawdown, sumSq;
      int i;

      peak = 0.0;
      sumSq = 0.0;
      for( i = optInTimePeriod; i-- != 0; )
      {
         value = inReal[today-i];
         if( i == optInTimePeriod-1 || value > peak )
            peak = value;
         if( peak != 0.0 )
         {
            drawdown = (100.0*(value-peak))/peak;
            sumSq += drawdown*drawdown;
         }
      }
      outReal[outIdx++] = sqrt(sumSq/optInTimePeriod);
      today++;
   }

   *outNBElement = outIdx;
   return TA_SUCCESS;
}
