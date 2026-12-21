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
 *  081726 MF,CC  Initial version (#228).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 *
 */

int ac_lookback(int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod)
{
   /* The oscillator's own window, plus the simple moving average taken over
    * the oscillator itself. Both terms are exactly the lookback of the
    * function they come from, so neither is restated here.
    */
   return ao_lookback( optInFastPeriod, optInSlowPeriod ) + sma_lookback( optInSignalPeriod );
}

TA_RetCode ac(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sumFast;
   double sumSlow;
   double sumSignal;
   double medianPrice;
   double trailingFast;
   double trailingSlow;
   double trailingOsc;
   double osc;
   double tempReal;
   int i;
   int outIdx;
   int trailingFastIdx;
   int trailingSlowIdx;
   int oscStartIdx;
   int lookbackTotal;
   int j;
   int runEndIdx;
   int fastInterval, slowInterval, signalInterval, fastNext, slowNext, signalNext;
   double t0, t1, t2, t3;

   /* Bill Williams' Accelerator/Decelerator Oscillator (New Trading
    * Dimensions, 1998): how fast the Awesome Oscillator is itself
    * accelerating, drawn as a zero-centred histogram.
    *
    *    AO_t = SMA(median, fast)_t - SMA(median, slow)_t
    *    AC_t = AO_t - SMA(AO, signal)_t
    *
    * Every leg is a plain SMA, so there is no seeding convention to get wrong
    * and no cross-library divergence of the kind an EMA brings.
    *
    * This is ta_codegen/input/ao/ao.c walking one derived series with a third
    * running sum layered on top: the oscillator is never materialised into an
    * array, it goes straight into a ring of the last `signal` values. The
    * order is the one ta_codegen/input/sma/sma.c uses -- the seed added in
    * index order, then one add of (new value - leaving value) per bar, then
    * the divide by the period -- for all three sums. Each leaving value starts
    * at 0.0, so the first step is the exact add that ends sma.c's seed. That
    * is what makes the composed reference in test_composite.c (TA_AO, TA_SMA
    * and TA_SUB) bit-exact rather than merely close. Any future drift in
    * either path is then a hard failure instead of a tolerance argument.
    *
    * Each total is DIVIDED by its period; it is not multiplied by a
    * precomputed 1/period, for the reason spelled out in ao.c and #117/#118.
    */

   /* This ptr will point on a circular buffer of at least
    * "optInSignalPeriod" element.
    */
   CIRCBUF_PROLOG(oscBuffer,double,32);

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = ac_lookback( optInFastPeriod, optInSlowPeriod, optInSignalPeriod );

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

   /* Allocate a circular buffer equal to the requested signal period. */
   CIRCBUF_INIT( oscBuffer, double, optInSignalPeriod );

   /* The first bar the oscillator is evaluated on for this call. It trails
    * the first output by the signal window, because that many oscillator
    * values have to exist before their average does.
    */
   oscStartIdx = startIdx - (optInSignalPeriod-1);

   sumFast = 0.0;
   sumSlow = 0.0;
   sumSignal = 0.0;
   trailingFastIdx = oscStartIdx - (optInFastPeriod-1);
   trailingSlowIdx = oscStartIdx - (optInSlowPeriod-1);

   /* Add-up both initial periods, except for the last value.
    *
    * One pass over the longer warm-up window replaces two overlapping passes.
    * A bar inside the shorter window is added to that total as it is reached,
    * so each total still accumulates exactly the same bars in exactly the same
    * ascending order two separate loops would have given it -- which is what
    * keeps each leg bit-identical to the TA_SMA that TA_AO would have called
    * had it been started at oscStartIdx.
    */
   i = startIdx - lookbackTotal;
   while( i < oscStartIdx )
   {
      medianPrice = (inHigh[i]+inLow[i])/2.0;
      if( i >= trailingFastIdx )
         sumFast += medianPrice;
      if( i >= trailingSlowIdx )
         sumSlow += medianPrice;
      i = i + 1;
   }

   trailingFast = 0.0;
   trailingSlow = 0.0;
   trailingOsc = 0.0;
   outIdx = 0;
   fastInterval = 4096;
   while( fastInterval < 32 * optInFastPeriod )
      fastInterval <<= 1;
   slowInterval = 4096;
   while( slowInterval < 32 * optInSlowPeriod )
      slowInterval <<= 1;
   signalInterval = 4096;
   while( signalInterval < 32 * optInSignalPeriod )
      signalInterval <<= 1;
   fastNext = oscStartIdx + fastInterval;
   slowNext = oscStartIdx + slowInterval;
   signalNext = startIdx + signalInterval;
   while( i <= endIdx )
   {
      runEndIdx = endIdx;
      if( fastNext <= runEndIdx )
         runEndIdx = fastNext - 1;
      if( slowNext <= runEndIdx )
         runEndIdx = slowNext - 1;
      if( signalNext <= runEndIdx )
         runEndIdx = signalNext - 1;
      if( i < startIdx )
      {
         /* Fill the signal ring with the oscillator values that precede the first
          * output. This is the same body as the main loop below minus the store --
          * the window is not full yet, so there is nothing to emit.
          */
         if( startIdx <= runEndIdx )
            runEndIdx = startIdx - 1;
         while( i <= runEndIdx )
         {
            medianPrice = (inHigh[i]+inLow[i])/2.0;
            sumFast += (medianPrice - trailingFast);
            sumSlow += (medianPrice - trailingSlow);
            osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
            trailingFast = (inHigh[trailingFastIdx]+inLow[trailingFastIdx])/2.0;
            trailingSlow = (inHigh[trailingSlowIdx]+inLow[trailingSlowIdx])/2.0;
            trailingFastIdx = trailingFastIdx + 1;
            trailingSlowIdx = trailingSlowIdx + 1;
            i = i + 1;

            oscBuffer[oscBuffer_Idx] = osc;
            sumSignal += osc;
            CIRCBUF_NEXT(oscBuffer);
         }
      }
      else
      {
         /* Proceed with the calculation for the requested range.
          * Note that this algorithm allows outReal to be the same
          * buffer as either input.
          */
         while( i <= runEndIdx )
         {
            medianPrice = (inHigh[i]+inLow[i])/2.0;
            sumFast += (medianPrice - trailingFast);
            sumSlow += (medianPrice - trailingSlow);
            osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
            trailingFast = (inHigh[trailingFastIdx]+inLow[trailingFastIdx])/2.0;
            trailingSlow = (inHigh[trailingSlowIdx]+inLow[trailingSlowIdx])/2.0;
            trailingFastIdx = trailingFastIdx + 1;
            trailingSlowIdx = trailingSlowIdx + 1;
            i = i + 1;

            /* Today's oscillator enters the signal window at its own slot, and the
             * value leaving that window on the next bar is read only after the ring
             * has advanced onto it.
             */
            oscBuffer[oscBuffer_Idx] = osc;
            sumSignal += (osc - trailingOsc);
            tempReal = osc - sumSignal / (double)optInSignalPeriod;
            CIRCBUF_NEXT(oscBuffer);
            trailingOsc = oscBuffer[oscBuffer_Idx];

            /* Every input read for this bar is done above, so the store is safe
             * when the caller aliases outReal over inHigh or inLow. Unlike ao.c
             * there is slack here -- the signal window puts both trailing indices
             * at least optInSignalPeriod-1 bars ahead of outIdx, so no reachable
             * parameter makes them collide -- but the order is kept anyway, so
             * that admitting a signal period of 1 would not silently reintroduce
             * the collision ao.c has to guard against.
             */
            outReal[outIdx] = tempReal;
            outIdx = outIdx + 1;
         }
      }

      /* sma.c's re-sum of the previous window, in its order, on each
       * sum's own bars: the oscillator's from oscStartIdx, the signal's from
       * startIdx. */
      if( i <= endIdx && i == fastNext )
      {
         t0 = trailingFast;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - (optInFastPeriod-1);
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
         for( j = optInFastPeriod & 3; j > 0; j-- )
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
         j = i - (optInSlowPeriod-1);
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
         for( j = optInSlowPeriod & 3; j > 0; j-- )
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
      if( i <= endIdx && i == signalNext )
      {
         t0 = oscBuffer[oscBuffer_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = oscBuffer_Idx + 1;
         while( j + 3 < optInSignalPeriod )
         {
            t1 += oscBuffer[j];
            t2 += oscBuffer[j + 1];
            t3 += oscBuffer[j + 2];
            t0 += oscBuffer[j + 3];
            j += 4;
         }
         if( j < optInSignalPeriod )
            t1 += oscBuffer[j];
         if( j + 1 < optInSignalPeriod )
            t2 += oscBuffer[j + 1];
         if( j + 2 < optInSignalPeriod )
            t3 += oscBuffer[j + 2];
         for( j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < oscBuffer_Idx )
         {
            t0 += oscBuffer[j];
            t1 += oscBuffer[j + 1];
            t2 += oscBuffer[j + 2];
            t3 += oscBuffer[j + 3];
            j += 4;
         }
         if( j < oscBuffer_Idx )
            t0 += oscBuffer[j];
         if( j + 1 < oscBuffer_Idx )
            t1 += oscBuffer[j + 1];
         if( j + 2 < oscBuffer_Idx )
            t2 += oscBuffer[j + 2];
         for( j = oscBuffer_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumSignal = (t0+t1)+(t2+t3);
         signalNext += signalInterval;
      }
   }

   CIRCBUF_DESTROY(oscBuffer);

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode ac_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sumFast, fast;
   double sumSlow, slow;
   double sumSignal, signalSum;
   double medianPrice;
   double trailingOsc;
   double osc;
   double tempReal;
   double t0, t1, t2, t3;
   int i, j, k;
   int outIdx;
   int trailingFastIdx;
   int trailingSlowIdx;
   int oscStartIdx;
   int lookbackTotal;
   int fastInterval, slowInterval, signalInterval;
   int barsUntilFast, barsUntilSlow, barsUntilSignal;

   CIRCBUF_PROLOG(oscBuffer,double,32);

   lookbackTotal = ac_lookback( optInFastPeriod, optInSlowPeriod, optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( oscBuffer, double, optInSignalPeriod );

   fastInterval = 4096;
   while( fastInterval < 32 * optInFastPeriod )
      fastInterval <<= 1;
   slowInterval = 4096;
   while( slowInterval < 32 * optInSlowPeriod )
      slowInterval <<= 1;
   signalInterval = 4096;
   while( signalInterval < 32 * optInSignalPeriod )
      signalInterval <<= 1;
   oscStartIdx = startIdx - (optInSignalPeriod-1);

   sumFast = 0.0;
   sumSlow = 0.0;
   sumSignal = 0.0;
   trailingFastIdx = oscStartIdx - (optInFastPeriod-1);
   trailingSlowIdx = oscStartIdx - (optInSlowPeriod-1);

   i = startIdx - lookbackTotal;
   while( i <= oscStartIdx )
   {
      medianPrice = (inHigh[i]+inLow[i])/2.0;
      if( i >= trailingFastIdx )
         sumFast += medianPrice;
      if( i >= trailingSlowIdx )
         sumSlow += medianPrice;
      i = i + 1;
   }
   osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
   oscBuffer[oscBuffer_Idx] = osc;
   sumSignal += osc;
   CIRCBUF_NEXT(oscBuffer);
   barsUntilFast = fastInterval;
   barsUntilSlow = slowInterval;

   /* The oscillator's re-sums count from oscStartIdx, so they run through the
    * bars before the first output too.
    */
   while( i <= startIdx )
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
      sumFast += (medianPrice - (inHigh[trailingFastIdx]+inLow[trailingFastIdx])/2.0);
      sumSlow += (medianPrice - (inHigh[trailingSlowIdx]+inLow[trailingSlowIdx])/2.0);
      osc = sumFast / (double)optInFastPeriod - sumSlow / (double)optInSlowPeriod;
      i = i + 1;
      trailingFastIdx = trailingFastIdx + 1;
      trailingSlowIdx = trailingSlowIdx + 1;
      oscBuffer[oscBuffer_Idx] = osc;
      sumSignal += osc;
      CIRCBUF_NEXT(oscBuffer);
   }

   outIdx = 0;
   outReal[outIdx] = osc - sumSignal / (double)optInSignalPeriod;
   outIdx++;
   barsUntilSignal = signalInterval;

   /* A stream never runs in place: read each leaving value at its step, and
    * re-sum each total from the values before i on its own bars.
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
      barsUntilSignal--;
      if( TA_UNLIKELY(barsUntilSignal <= 0) )
      {
         barsUntilSignal = signalInterval;
         t0 = oscBuffer[oscBuffer_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = oscBuffer_Idx + 1;
         while( j + 3 < optInSignalPeriod )
         {
            t1 += oscBuffer[j];
            t2 += oscBuffer[j + 1];
            t3 += oscBuffer[j + 2];
            t0 += oscBuffer[j + 3];
            j += 4;
         }
         if( j < optInSignalPeriod )
            t1 += oscBuffer[j];
         if( j + 1 < optInSignalPeriod )
            t2 += oscBuffer[j + 1];
         if( j + 2 < optInSignalPeriod )
            t3 += oscBuffer[j + 2];
         for( j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < oscBuffer_Idx )
         {
            t0 += oscBuffer[j];
            t1 += oscBuffer[j + 1];
            t2 += oscBuffer[j + 2];
            t3 += oscBuffer[j + 3];
            j += 4;
         }
         if( j < oscBuffer_Idx )
            t0 += oscBuffer[j];
         if( j + 1 < oscBuffer_Idx )
            t1 += oscBuffer[j + 1];
         if( j + 2 < oscBuffer_Idx )
            t2 += oscBuffer[j + 2];
         for( j = oscBuffer_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumSignal = (t0+t1)+(t2+t3);
      }
      medianPrice = (inHigh[i]+inLow[i])/2.0;
      fast = sumFast + (medianPrice - (inHigh[trailingFastIdx]+inLow[trailingFastIdx])/2.0);
      slow = sumSlow + (medianPrice - (inHigh[trailingSlowIdx]+inLow[trailingSlowIdx])/2.0);
      sumFast = fast;
      sumSlow = slow;
      osc = fast / (double)optInFastPeriod - slow / (double)optInSlowPeriod;
      i = i + 1;
      trailingFastIdx = trailingFastIdx + 1;
      trailingSlowIdx = trailingSlowIdx + 1;
      trailingOsc = oscBuffer[oscBuffer_Idx];
      oscBuffer[oscBuffer_Idx] = osc;
      signalSum = sumSignal + (osc - trailingOsc);
      sumSignal = signalSum;
      tempReal = osc - signalSum / (double)optInSignalPeriod;
      outReal[outIdx] = tempReal;
      outIdx++;
      CIRCBUF_NEXT(oscBuffer);
   }

   CIRCBUF_DESTROY(oscBuffer);

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
