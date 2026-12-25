/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 KM     Initial version (#687).
 *  122326 MF,CC  Keep the window's returns, one logarithm per bar.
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
   double price, prevPrice, ret, dev;
   double dPeriod, invPeriod, meanDev, moment2, sqrtAnnual;
   int i, j, outIdx, ringSize, barsSinceReseed;

   /* The returns before the current bar's, oldest at retRing_Idx. */
   CIRCBUF_PROLOG(retRing,double,64);

   if( startIdx < optInTimePeriod )
      startIdx = optInTimePeriod;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   ringSize = optInTimePeriod - 1;
   CIRCBUF_INIT( retRing, double, ringSize );

   dPeriod = (double)optInTimePeriod;
   invPeriod = 1.0 / dPeriod;
   sqrtAnnual = sqrt(optInAnnualization);

   prevPrice = inReal[startIdx-optInTimePeriod];

   price = inReal[startIdx-optInTimePeriod+1];
   ret = 0.0;
   if( price > 0.0 && prevPrice > 0.0 )
      ret = log( price / prevPrice );
   shift = ret;

   periodTotal1 = 0.0;
   periodTotal2 = 0.0;
   i = startIdx - optInTimePeriod + 1;
   for( j=0; j < ringSize; j++ )
   {
      price = inReal[i+j];
      ret = ( price > 0.0 && prevPrice > 0.0 ) ? log( price / prevPrice ) : 0.0;
      prevPrice = price;
      retRing[j] = ret;
   }
   /* A loop of its own: clang spills the totals around every log() call. */
   for( j=0; j < ringSize; j++ )
   {
      dev = retRing[j] - shift;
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

      barsSinceReseed--;
      if( moment2 < 0.01 * peakTotal2
         || barsSinceReseed <= 0 )
      {
         barsSinceReseed = 32 * optInTimePeriod;

         dev = 0.0;
         for( j=retRing_Idx; j < ringSize; j++ )
            dev += retRing[j];
         for( j=0; j < retRing_Idx; j++ )
            dev += retRing[j];
         dev += ret;
         shift = dev * invPeriod;

         periodTotal1 = 0.0;
         periodTotal2 = 0.0;
         for( j=retRing_Idx; j < ringSize; j++ )
         {
            dev = retRing[j] - shift;
            periodTotal1 += dev;
            periodTotal2 += dev * dev;
         }
         for( j=0; j < retRing_Idx; j++ )
         {
            dev = retRing[j] - shift;
            periodTotal1 += dev;
            periodTotal2 += dev * dev;
         }
         dev = ret - shift;
         periodTotal1 += dev;
         periodTotal2 += dev * dev;

         meanDev = periodTotal1 * invPeriod;
         moment2 = periodTotal2 - meanDev * periodTotal1;

         if( moment2 < 0.000001 * periodTotal2 )
         {
            shift = ret;
            periodTotal1 = 0.0;
            periodTotal2 = 0.0;
            for( j=retRing_Idx; j < ringSize; j++ )
            {
               dev = retRing[j] - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            for( j=0; j < retRing_Idx; j++ )
            {
               dev = retRing[j] - shift;
               periodTotal1 += dev;
               periodTotal2 += dev * dev;
            }
            meanDev = periodTotal1 * invPeriod;
            moment2 = periodTotal2 - meanDev * periodTotal1;
         }
         peakTotal2 = periodTotal2;
      }

      outReal[outIdx++] = ( moment2 > 0.0 )
      ? sqrtAnnual * sqrt(moment2 / (dPeriod-1.0)) : 0.0;

      dev = retRing[retRing_Idx] - shift;
      periodTotal1 -= dev;
      periodTotal2 -= dev * dev;
      retRing[retRing_Idx] = ret;
      CIRCBUF_NEXT(retRing);
      i++;
   } while( i <= endIdx );

   CIRCBUF_DESTROY(retRing);

   *outNBElement = outIdx;
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} the ring holds only the returns the call drops; a stream needs the whole window */
TA_RetCode hv_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   double optInAnnualization,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double shift, periodTotal1, periodTotal2, peakTotal2;
   double price, prevPrice, windowPrevPrice, ret, dev;
   double dPeriod, invPeriod, meanDev, moment2, sqrtAnnual;
   int i, j, outIdx, trailingIdx, windowStart, barsSinceReseed, nbKept;

   /* The returns the coming bars drop, oldest at retRing_Idx. */
   CIRCBUF_PROLOG(retRing,double,64);

   if( startIdx < optInTimePeriod )
      startIdx = optInTimePeriod;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A call of few bars drops few: it keeps no more, and allocates nothing. */
   nbKept = endIdx-startIdx+1;
   if( nbKept > optInTimePeriod-1 )
      nbKept = optInTimePeriod-1;
   CIRCBUF_INIT( retRing, double, nbKept );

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
   for( j=0; j < optInTimePeriod-1; j++ )
   {
      price = inReal[trailingIdx+1+j];
      ret = 0.0;
      if( price > 0.0 && prevPrice > 0.0 )
         ret = log( price / prevPrice );
      prevPrice = price;
      if( j < nbKept )
         retRing[j] = ret;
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
      }

      outReal[outIdx++] = ( moment2 > 0.0 )
      ? sqrtAnnual * sqrt(moment2 / (dPeriod-1.0)) : 0.0;

      dev = retRing[retRing_Idx] - shift;
      periodTotal1 -= dev;
      periodTotal2 -= dev * dev;
      retRing[retRing_Idx] = ret;
      CIRCBUF_NEXT(retRing);
      i++;
   } while( i <= endIdx );

   CIRCBUF_DESTROY(retRing);

   *outNBElement = outIdx;
   *outBegIdx = startIdx;

   return TA_SUCCESS;
}
