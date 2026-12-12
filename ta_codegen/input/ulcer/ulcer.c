/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *  QI       QuantIntellect
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 KM     Initial Version (#627).
 *  120226 MF,CC  One division per new peak; 4 bars per batch pass (#627).
 *  121226 QI     A peak under 100/DBL_MAX no longer turns the window into NaN.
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

   /* Each window is summed afresh, oldest bar first, so a value does not
    * depend on startIdx. Keep the term unconditional: at a new peak or a tie
    * it is +0.0, a zero peak gives a zero scale, and a test around it is a
    * second branch per bar.
    */
   while( today <= endIdx )
   {
      double peak, scale, up, value, drawdown, sumSq;
      int i;

      peak = 0.0;
      scale = 0.0;
      sumSq = 0.0;
      for( i = optInTimePeriod; i-- != 0; )
      {
         value = inReal[today-i];
         if( i == optInTimePeriod-1 || value > peak )
         {
            peak = value;
            scale = 0.0;
            if( peak != 0.0 )
               scale = 100.0/peak;
         }
         drawdown = (value-peak)*scale;
         sumSq += drawdown*drawdown;
      }
      if( TA_UNLIKELY(!IS_FINITE(sumSq)) )
      {
         /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
          * again with each such peak and its differences scaled by 2^64,
          * which is exact: every term keeps the bits it has on the series
          * scaled up into range by a power of two.
          */
         peak = 0.0;
         scale = 0.0;
         up = 1.0;
         sumSq = 0.0;
         for( i = optInTimePeriod; i-- != 0; )
         {
            value = inReal[today-i];
            if( i == optInTimePeriod-1 || value > peak )
            {
               peak = value;
               up = 1.0;
               scale = 0.0;
               if( peak != 0.0 )
                  scale = 100.0/peak;
               if( !IS_FINITE(scale) )
               {
                  up = 18446744073709551616.0;
                  scale = 100.0/(peak*up);
               }
            }
            drawdown = ((value-peak)*up)*scale;
            sumSq += drawdown*drawdown;
         }
      }
      outReal[outIdx++] = sqrt(sumSq/optInTimePeriod);
      today++;
   }

   *outNBElement = outIdx;
   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} */
TA_RetCode ulcer_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double peak, scale, up, value, drawdown, sumSq;
   double p0, p1, p2, p3, c0, c1, c2, c3, s0, s1, s2, s3;
   int lookback, today, outIdx, i, j, b, lanes;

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

   /* 4 bars per pass, each lane with its own peak, scale and sum, scanned in
    * the base's order: the same bits, with 4 independent chains in flight.
    * Every window of a pass is read before any of its outputs is written, and
    * the next pass reads past them, so outReal may alias inReal. A pass with
    * a non-finite sum writes nothing and leaves the rest to the loop below.
    */
   lanes = 1;
   while( lanes != 0 && today + 3 <= endIdx )
   {
      b = today - lookback;
      p0 = inReal[b];
      p1 = inReal[b+1];
      p2 = inReal[b+2];
      p3 = inReal[b+3];
      c0 = 0.0;
      if( p0 != 0.0 )
         c0 = 100.0/p0;
      c1 = 0.0;
      if( p1 != 0.0 )
         c1 = 100.0/p1;
      c2 = 0.0;
      if( p2 != 0.0 )
         c2 = 100.0/p2;
      c3 = 0.0;
      if( p3 != 0.0 )
         c3 = 100.0/p3;
      s0 = 0.0;
      s1 = 0.0;
      s2 = 0.0;
      s3 = 0.0;
      for( j = 1; j < optInTimePeriod; j++ )
      {
         value = inReal[b+j];
         if( value > p0 )
         {
            p0 = value;
            c0 = 0.0;
            if( p0 != 0.0 )
               c0 = 100.0/p0;
         }
         drawdown = (value-p0)*c0;
         s0 += drawdown*drawdown;
         value = inReal[b+j+1];
         if( value > p1 )
         {
            p1 = value;
            c1 = 0.0;
            if( p1 != 0.0 )
               c1 = 100.0/p1;
         }
         drawdown = (value-p1)*c1;
         s1 += drawdown*drawdown;
         value = inReal[b+j+2];
         if( value > p2 )
         {
            p2 = value;
            c2 = 0.0;
            if( p2 != 0.0 )
               c2 = 100.0/p2;
         }
         drawdown = (value-p2)*c2;
         s2 += drawdown*drawdown;
         value = inReal[b+j+3];
         if( value > p3 )
         {
            p3 = value;
            c3 = 0.0;
            if( p3 != 0.0 )
               c3 = 100.0/p3;
         }
         drawdown = (value-p3)*c3;
         s3 += drawdown*drawdown;
      }
      if( TA_UNLIKELY(!IS_FINITE(s0+s1+s2+s3)) )
         lanes = 0;
      else
      {
         outReal[outIdx] = sqrt(s0/optInTimePeriod);
         outReal[outIdx+1] = sqrt(s1/optInTimePeriod);
         outReal[outIdx+2] = sqrt(s2/optInTimePeriod);
         outReal[outIdx+3] = sqrt(s3/optInTimePeriod);
         outIdx += 4;
         today += 4;
      }
   }

   while( today <= endIdx )
   {
      peak = 0.0;
      scale = 0.0;
      sumSq = 0.0;
      for( i = optInTimePeriod; i-- != 0; )
      {
         value = inReal[today-i];
         if( i == optInTimePeriod-1 || value > peak )
         {
            peak = value;
            scale = 0.0;
            if( peak != 0.0 )
               scale = 100.0/peak;
         }
         drawdown = (value-peak)*scale;
         sumSq += drawdown*drawdown;
      }
      if( TA_UNLIKELY(!IS_FINITE(sumSq)) )
      {
         /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
          * again with each such peak and its differences scaled by 2^64,
          * which is exact: every term keeps the bits it has on the series
          * scaled up into range by a power of two.
          */
         peak = 0.0;
         scale = 0.0;
         up = 1.0;
         sumSq = 0.0;
         for( i = optInTimePeriod; i-- != 0; )
         {
            value = inReal[today-i];
            if( i == optInTimePeriod-1 || value > peak )
            {
               peak = value;
               up = 1.0;
               scale = 0.0;
               if( peak != 0.0 )
                  scale = 100.0/peak;
               if( !IS_FINITE(scale) )
               {
                  up = 18446744073709551616.0;
                  scale = 100.0/(peak*up);
               }
            }
            drawdown = ((value-peak)*up)*scale;
            sumSq += drawdown*drawdown;
         }
      }
      outReal[outIdx++] = sqrt(sumSq/optInTimePeriod);
      today++;
   }

   *outNBElement = outIdx;
   return TA_SUCCESS;
}
