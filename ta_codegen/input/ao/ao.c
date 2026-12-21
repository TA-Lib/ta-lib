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
 *  081626 MF,CC  Initial version (#227).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 *
 */

int ao_lookback(int optInFastPeriod, int optInSlowPeriod)
{
   /* The longer of the two windows drives the lookback, and it is the lookback
    * of that window's SMA. There is no swap of an inverted pair, so the max is
    * taken over the periods exactly as the caller gave them.
    */
   return sma_lookback( max(optInFastPeriod, optInSlowPeriod) );
}

TA_RetCode ao(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sumFast;
   double sumSlow;
   double medianPrice;
   double trailingFast;
   double trailingSlow;
   double tempReal;
   size_t i;
   size_t outIdx;
   size_t trailingFastIdx;
   size_t trailingSlowIdx;
   size_t lookbackTotal;
   size_t j;
   size_t runEndIdx;
   size_t fastInterval, slowInterval, fastNext, slowNext;
   double t0, t1, t2, t3;

   /* Bill Williams' Awesome Oscillator (New Trading Dimensions, 1998): the
    * spread between a short and a long simple moving average of the median
    * price, drawn as a zero-centred histogram.
    *
    *    median_t = (high_t + low_t) / 2
    *    AO_t     = SMA(median, fast)_t - SMA(median, slow)_t
    *
    * Both legs are plain SMAs, so there is no seeding convention to get wrong
    * and no cross-library divergence of the kind an EMA brings.
    *
    * This is two copies of ta_codegen/input/sma/sma.c walking one derived
    * series, sharing a single pass: the same running-sum order and the same
    * divide by the period. Each leaving value starts at 0.0, so the first
    * step is the exact add that ends sma.c's seed. Keeping the arithmetic
    * identical is what makes the composed reference in test_composite.c --
    * TA_MEDPRICE, two TA_SMA calls and a TA_SUB -- bit-exact rather than
    * merely close, so any future drift in either path is a hard failure
    * instead of a tolerance argument.
    *
    * In particular each total is DIVIDED by its period; it is not multiplied
    * by a precomputed 1/period. Tulip's ao.c multiplies by per5/per34, which
    * costs it up to one ULP against TA_SMA. Dividing buys the memcmp
    * differential, which is the stronger of the two gates (#117, #118).
    *
    * An inverted pair (fast > slow) is NOT swapped, unlike MACD and APO. The
    * lookback is well defined either way and the result is simply -AO, so the
    * swap would buy nothing and would have to be duplicated in ao_lookback.
    */

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = (size_t)ao_lookback( optInFastPeriod, optInSlowPeriod );

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   sumFast = 0.0;
   sumSlow = 0.0;
   trailingFastIdx = startIdx - (size_t)(optInFastPeriod-1);
   trailingSlowIdx = startIdx - (size_t)(optInSlowPeriod-1);

   /* Add-up both initial periods, except for the last value.
    *
    * One pass over the longer warm-up window replaces two overlapping passes.
    * A bar inside the shorter window is added to that total as it is reached,
    * so each total still accumulates exactly the same bars in exactly the same
    * ascending order two separate loops would have given it -- which is what
    * keeps each leg bit-identical to the TA_SMA called with this same startIdx.
    */
   i = startIdx - lookbackTotal;
   while( i < startIdx )
   {
      medianPrice = (inHigh[i]+inLow[i])/2.0;
      if( i >= trailingFastIdx )
         sumFast += medianPrice;
      if( i >= trailingSlowIdx )
         sumSlow += medianPrice;
      i = i + 1;
   }

   /* Proceed with the calculation for the requested range.
    * Note that this algorithm allows outReal to be the same
    * buffer as either input.
    */
   trailingFast = 0.0;
   trailingSlow = 0.0;
   outIdx = 0;
   fastInterval = 4096;
   while( fastInterval < 32 * (size_t)optInFastPeriod )
      fastInterval <<= 1;
   slowInterval = 4096;
   while( slowInterval < 32 * (size_t)optInSlowPeriod )
      slowInterval <<= 1;
   fastNext = startIdx + fastInterval;
   slowNext = startIdx + slowInterval;
   while( i <= endIdx )
   {
      runEndIdx = endIdx;
      if( fastNext <= runEndIdx )
         runEndIdx = fastNext - 1;
      if( slowNext <= runEndIdx )
         runEndIdx = slowNext - 1;
      while( i <= runEndIdx )
      {
         medianPrice = (inHigh[i]+inLow[i])/2.0;
         sumFast += (medianPrice - trailingFast);
         sumSlow += (medianPrice - trailingSlow);
         i = i + 1;

         tempReal = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;

         /* Read both trailing bars before writing the output. When startIdx is
          * clamped to the lookback the longer window's trailing index equals
          * outIdx exactly, so a store hoisted above this would read back the
          * value it had just overwritten whenever the caller aliases outReal
          * over inHigh or inLow.
          */
         trailingFast = (inHigh[i-(size_t)optInFastPeriod]+inLow[i-(size_t)optInFastPeriod])/2.0;
         trailingSlow = (inHigh[i-(size_t)optInSlowPeriod]+inLow[i-(size_t)optInSlowPeriod])/2.0;

         outReal[outIdx] = tempReal;
         outIdx = outIdx + 1;
      }

      /* sma.c's re-sum of the previous window, in its order, on each
       * total's own bars. */
      if( i <= endIdx && i == fastNext )
      {
         t0 = trailingFast;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - (size_t)(optInFastPeriod-1);
         while( j + 3 < i )
         {
            t1 += (inHigh[j]+inLow[j])/2.0;
            t2 += (inHigh[j + 1]+inLow[j + 1])/2.0;
            t3 += (inHigh[j + 2]+inLow[j + 2])/2.0;
            t0 += (inHigh[j + 3]+inLow[j + 3])/2.0;
            j += 4;
         }
         if( j < i )
            t1 += (inHigh[j]+inLow[j])/2.0;
         if( j + 1 < i )
            t2 += (inHigh[j + 1]+inLow[j + 1])/2.0;
         if( j + 2 < i )
            t3 += (inHigh[j + 2]+inLow[j + 2])/2.0;
         for( j = (size_t)optInFastPeriod & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumFast = (t0+t1)+(t2+t3);
         fastNext += fastInterval;
      }
      if( i <= endIdx && i == slowNext )
      {
         t0 = trailingSlow;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - (size_t)(optInSlowPeriod-1);
         while( j + 3 < i )
         {
            t1 += (inHigh[j]+inLow[j])/2.0;
            t2 += (inHigh[j + 1]+inLow[j + 1])/2.0;
            t3 += (inHigh[j + 2]+inLow[j + 2])/2.0;
            t0 += (inHigh[j + 3]+inLow[j + 3])/2.0;
            j += 4;
         }
         if( j < i )
            t1 += (inHigh[j]+inLow[j])/2.0;
         if( j + 1 < i )
            t2 += (inHigh[j + 1]+inLow[j + 1])/2.0;
         if( j + 2 < i )
            t3 += (inHigh[j + 2]+inLow[j + 2])/2.0;
         for( j = (size_t)optInSlowPeriod & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumSlow = (t0+t1)+(t2+t3);
         slowNext += slowInterval;
      }
   }

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode ao_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sumFast, fast;
   double sumSlow, slow;
   double medianPrice;
   double tempReal;
   double t0, t1, t2, t3;
   int i, j, k;
   int outIdx;
   int trailingFastIdx;
   int trailingSlowIdx;
   int lookbackTotal;
   int fastInterval, slowInterval, barsUntilFast, barsUntilSlow;

   lookbackTotal = ao_lookback( optInFastPeriod, optInSlowPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   fastInterval = 4096;
   while( fastInterval < 32 * optInFastPeriod )
      fastInterval <<= 1;
   slowInterval = 4096;
   while( slowInterval < 32 * optInSlowPeriod )
      slowInterval <<= 1;
   sumFast = 0.0;
   sumSlow = 0.0;
   trailingFastIdx = startIdx - (optInFastPeriod-1);
   trailingSlowIdx = startIdx - (optInSlowPeriod-1);

   i = startIdx - lookbackTotal;
   while( i <= startIdx )
   {
      medianPrice = (inHigh[i]+inLow[i])/2.0;
      if( i >= trailingFastIdx )
         sumFast += medianPrice;
      if( i >= trailingSlowIdx )
         sumSlow += medianPrice;
      i = i + 1;
   }

   outIdx = 0;
   outReal[outIdx] = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
   outIdx++;
   barsUntilFast = fastInterval;
   barsUntilSlow = slowInterval;

   /* A stream never runs in place: read each leaving value at its step, and
    * re-sum each total from the bars before i on its own bars.
    */
   while( i <= endIdx )
   {
      barsUntilFast--;
      if( TA_UNLIKELY(barsUntilFast <= 0) )
      {
         barsUntilFast = fastInterval;
         t0 = 0.0;
         t1 = 0.0;
         t2 = 0.0;
         t3 = (inHigh[trailingFastIdx]+inLow[trailingFastIdx])/2.0;
         for( j = i - (optInFastPeriod-1); j < i; j++ ) {
            tempReal = t0 + (inHigh[j]+inLow[j])/2.0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumFast = (t0+t1)+(t2+t3);
      }
      barsUntilSlow--;
      if( TA_UNLIKELY(barsUntilSlow <= 0) )
      {
         barsUntilSlow = slowInterval;
         t0 = 0.0;
         t1 = 0.0;
         t2 = 0.0;
         t3 = (inHigh[trailingSlowIdx]+inLow[trailingSlowIdx])/2.0;
         for( k = i - (optInSlowPeriod-1); k < i; k++ ) {
            tempReal = t0 + (inHigh[k]+inLow[k])/2.0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumSlow = (t0+t1)+(t2+t3);
      }
      medianPrice = (inHigh[i]+inLow[i])/2.0;
      fast = sumFast + (medianPrice - (inHigh[trailingFastIdx]+inLow[trailingFastIdx])/2.0);
      slow = sumSlow + (medianPrice - (inHigh[trailingSlowIdx]+inLow[trailingSlowIdx])/2.0);
      sumFast = fast;
      sumSlow = slow;
      i = i + 1;
      trailingFastIdx = trailingFastIdx + 1;
      trailingSlowIdx = trailingSlowIdx + 1;
      outReal[outIdx] = fast / (double)optInFastPeriod - slow / (double)optInSlowPeriod;
      outIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
