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
 *  120826 KM     Initial version (#687).
 */

int hv_lookback(int optInTimePeriod,
   double optInAnnualization)
{
   (void)optInAnnualization;

   return optInTimePeriod;
}

TA_RetCode hv(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   double optInAnnualization,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double shift, periodTotal1, periodTotal2, peakTotal2;
   double price, prevPrice, trailingPrevPrice, windowPrevPrice, ret, dev;
   double dPeriod, invPeriod, meanDev, moment2, sqrtAnnual;
   int i, j, outIdx, trailingIdx, windowStart, barsSinceReseed;

   if( startIdx < optInTimePeriod )
      startIdx = optInTimePeriod;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   dPeriod = (double)optInTimePeriod;
   invPeriod = 1.0 / dPeriod;
   sqrtAnnual = sqrt(optInAnnualization);

   trailingIdx = startIdx - optInTimePeriod;
   prevPrice = inReal[trailingIdx];

   price = inReal[trailingIdx+1];
   ret = 0.0;
   if( price > 0.0 && prevPrice > 0.0 )
      ret = log( price / prevPrice );
   shift = ret;

   periodTotal1 = 0.0;
   periodTotal2 = 0.0;
   for( j=trailingIdx+1; j < startIdx; j++ )
   {
      price = inReal[j];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 )
         ret = log( price / prevPrice );
      prevPrice = price;
      dev = ret - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
   }

   i = startIdx;
   outIdx = 0;
   barsSinceReseed = 32 * optInTimePeriod;
   peakTotal2 = periodTotal2;
   do
   {
      price = inReal[i];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 )
         ret = log( price / prevPrice );
      prevPrice = price;
      dev = ret - shift;
      periodTotal1 += dev;
      periodTotal2 += dev * dev;
      peakTotal2 = ( periodTotal2 > peakTotal2 ) ? periodTotal2 : peakTotal2;

      meanDev = periodTotal1 * invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;

      trailingPrevPrice = inReal[trailingIdx];
      trailingIdx++;
      price = inReal[trailingIdx];
      ret = 0.0;
      if( price > 0.0 && trailingPrevPrice > 0.0 )
         ret = log( price / trailingPrevPrice );
      dev = ret - shift;
      periodTotal1 -= dev;
      periodTotal2 -= dev * dev;

      barsSinceReseed--;
      if( moment2 < 0.01 * peakTotal2
         || barsSinceReseed <= 0 )
      {
         barsSinceReseed = 32 * optInTimePeriod;

         windowStart = i - optInTimePeriod + 1;

         windowPrevPrice = inReal[windowStart-1];
         dev = 0.0;
         for( j=windowStart; j <= i; j++ )
         {
            price = inReal[j];
            ret = 0.0;
            if( price > 0.0 && windowPrevPrice > 0.0 )
               ret = log( price / windowPrevPrice );
            windowPrevPrice = price;
            dev += ret;
         }
         shift = dev * invPeriod;

         windowPrevPrice = inReal[windowStart-1];
         periodTotal1 = 0.0;
         periodTotal2 = 0.0;
         for( j=windowStart; j <= i; j++ )
         {
            price = inReal[j];
            ret = 0.0;
            if( price > 0.0 && windowPrevPrice > 0.0 )
               ret = log( price / windowPrevPrice );
            windowPrevPrice = price;
            dev = ret - shift;
            periodTotal1 += dev;
            periodTotal2 += dev * dev;
         }

         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;

         if( moment2 < 0.000001 * periodTotal2 )
         {
            shift = ret;
            windowPrevPrice = inReal[windowStart-1];
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j=windowStart; j <= i; j++ )
            {
               price = inReal[j];
               ret = 0.0;
               if( price > 0.0 && windowPrevPrice > 0.0 )
                  ret = log( price / windowPrevPrice );
               windowPrevPrice = price;
               dev = ret - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
         }
         peakTotal2 = periodTotal2;

         price = inReal[windowStart];
         ret = 0.0;
         if( price > 0.0 && inReal[windowStart-1] > 0.0 )
            ret = log( price / inReal[windowStart-1] );
         dev = ret - shift;
         periodTotal1 -= dev;
         periodTotal2 -= dev * dev;
      }

      outReal[outIdx++] = ( moment2 > 0.0 )
      ? sqrtAnnual * sqrt(moment2 / (dPeriod-1.0)) : 0.0;
      i++;
   } while( i <= endIdx );

   *outNBElement = outIdx;
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}
