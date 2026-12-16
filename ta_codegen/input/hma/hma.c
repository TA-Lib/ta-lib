/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  YV       Yvictor (@Yvictor)
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  072226 MF,CC  First version (issue #139).
 *  072326 MF,CC  Fused single-pass rewrite: rolling sums + sqrt(n)-sized
 *                CIRCBUF, no whole-range temporaries (issue #139).
 *  080926 MF,CC  Allow period of 1. Just copy input into output.
 *  102926 YV,CC  Weights in double (PR #565).
 *  102926 MF,CC  Steady loop: fewer live values, sqrt(n)-slot ring,
 *                unlikely re-anchors (PR #565).
 *  121226 MF,CC  TA_WMA's faster arithmetic (issue #692).
 *  121226 MF,CC  Streaming: rebuild the totals in locals (MSVC miscompile).
 *
 */

int hma_lookback(int optInTimePeriod)
{
   int sqrtPeriod;

   sqrtPeriod = (int)sqrt((double)optInTimePeriod);

   return wma_lookback(optInTimePeriod) + wma_lookback(sqrtPeriod);
}

TA_RetCode hma(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int lookbackTotal, lookbackSqrt;
   int halfPeriod, sqrtPeriod, ringSize;
   int wmaStartIdx, today, outIdx, runEndIdx, runLength;
   double dividerFull, dividerHalf, dividerSqrt;
   int trailingIdxFull, trailingIdxHalf;
   double periodSubFull, periodSumFull, trailingFull;
   double periodSubHalf, periodSumHalf, trailingHalf, subHalf;
   double periodSubSqrt, periodSumSqrt;
   double tempReal, fullOut, halfOut, diffReal;
   int jFull, jHalf, q, ringWalk, lookbackFull, lookbackHalf;
   int barsUntilAnchorFull, barsUntilAnchorHalf, barsUntilAnchorSqrt;
   double tempReal2;
   /* The newest bar's weight in each stage: the stage's period. */
   double weightFull, weightHalf, weightSqrt;
   /* Keep the weights double: they stay exact (never above the period), and
    * an integer weight slows the Rust loop. */
   double rw;

   /* The de-lagged series needs only its last sqrt(n) values, so the whole
    * computation runs in one pass over a single window into the input:
    * three interleaved WMA rolling sums plus this small ring. The ring has
    * sqrt(n) slots: on the stack while that fits the 50-slot prolog
    * (optInTimePeriod <= 2600), TA_Malloc from optInTimePeriod = 2601 up.
    */
   CIRCBUF_PROLOG(dRing,double,50);

   /* Hull Moving Average (Alan Hull, 2005):
    *
    *    HMA(n) = WMA( 2*WMA(price, Integer(n/2)) - WMA(price, n), Integer(SquareRoot(n)) )
    *
    * Both derived periods use the author's Integer() truncation; some other
    * published sources round to nearest instead, which is a visibly different
    * line. See hma.md and issue #139.
    *
    * Each of the three WMAs keeps TA_WMA's exact accumulation order
    * (one step per total and bar, same re-anchor bars), so this fused pass is
    * BIT-IDENTICAL to composing three TA_WMA calls -- the composite
    * differential in test_composite1.c holds it to that, memcmp-exact.
    */

   /* No smoothing at period of 1: the output is a copy of the input
    * (same convention as TA_MA for every MAType). Explicit because the
    * formula has no value there -- Integer(1/2) is 0 -- and the degenerate
    * arm below would leave a cancellation residual instead of a copy.
    */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx = startIdx;
      outIdx = 0;
      today = startIdx;
      while( today <= endIdx )
         outReal[outIdx++] = inReal[today++];
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   halfPeriod = optInTimePeriod / 2;
   sqrtPeriod = (int)sqrt((double)optInTimePeriod);

   lookbackSqrt  = wma_lookback(sqrtPeriod);
   lookbackTotal = wma_lookback(optInTimePeriod) + lookbackSqrt;

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* The two price WMAs are anchored where the first de-lagged value is
    * needed: lookbackSqrt bars before the first requested output.
    * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
    */
   wmaStartIdx = startIdx - lookbackSqrt;

   weightFull = (double)optInTimePeriod;
   dividerFull = (double)optInTimePeriod*(optInTimePeriod+1)/2.0;

   /* Each WMA stage counts its first bar as due for a re-anchor, as TA_WMA
    * does: the window scan also primes the totals.
    */
   lookbackFull = optInTimePeriod - 1;
   periodSubFull = 0.0;
   periodSumFull = 0.0;
   trailingIdxFull = wmaStartIdx - lookbackFull;
   barsUntilAnchorFull = 1;
   trailingFull = 0.0;

   outIdx = 0;

   /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
    * param so the stream analyzer sees a param-pure dual-mode split. */
   if( (optInTimePeriod == 2) || (optInTimePeriod == 3) )
   {
      /* Degenerate regime, optInTimePeriod 2 or 3 only: halfPeriod and
       * sqrtPeriod are both 1, and a period-1 WMA is the identity (TA_WMA's
       * own short-circuit). The whole formula collapses to
       *    HMA[t] = 2*price[t] - WMA(price, n)[t]
       * with no de-lag ring at all. In-place note: the output store lands on
       * the SAME slot the trailing read just consumed (zero margin), so the
       * read stays ordered before the store.
       */
      for( today = startIdx; today <= endIdx; today++ )
      {
         tempReal = inReal[today];
         barsUntilAnchorFull--;
         if( barsUntilAnchorFull <= 0 )
         {
            barsUntilAnchorFull = 6 * optInTimePeriod;
            periodSubFull = 0.0;
            periodSumFull = 0.0;
            rw = 1.0;
            for( jFull = today - lookbackFull; jFull <= today; jFull++ )
            {
               tempReal2 = inReal[jFull];
               periodSubFull += tempReal2;
               periodSumFull += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumFull -= periodSubFull - tempReal*weightFull;
            periodSubFull += tempReal - trailingFull;
         }
         trailingFull = inReal[trailingIdxFull];
         trailingIdxFull++;
         fullOut = periodSumFull/dividerFull;
         outReal[outIdx++] = 2.0*tempReal - fullOut;
      }
   }
   else
   {
      /* General regime: optInTimePeriod >= 4, so halfPeriod >= 2 and
       * sqrtPeriod >= 2 -- no period-1 special cases below this point.
       */
      weightHalf = (double)halfPeriod;
      weightSqrt = (double)sqrtPeriod;
      dividerHalf = (double)halfPeriod*(halfPeriod+1)/2.0;
      dividerSqrt = (double)sqrtPeriod*(sqrtPeriod+1)/2.0;

      lookbackHalf = halfPeriod - 1;
      periodSubHalf = 0.0;
      periodSumHalf = 0.0;
      trailingIdxHalf = wmaStartIdx - lookbackHalf;
      barsUntilAnchorHalf = 1;
      trailingHalf = 0.0;

      /* The de-lagged value computed at bar t leaves the outer WMA's window
       * sqrtPeriod bars later, so a single-cursor ring of sqrtPeriod slots
       * still holds it when it leaves: subtract the slot, overwrite it with
       * the current value, advance. The warm-up leaves the last slot unfilled;
       * the first bar re-anchors and never subtracts it.
       */
      ringSize = sqrtPeriod;
      CIRCBUF_INIT(dRing,double,ringSize);
      dRing[ringSize-1] = 0.0;

      /* Warm-up: the sqrtPeriod-1 de-lagged values before the first output
       * fill the ring, which the outer WMA's first re-anchor then reads.
       */
      for( today = wmaStartIdx; today < startIdx; today++ )
      {
         tempReal = inReal[today];
         barsUntilAnchorFull--;
         if( barsUntilAnchorFull <= 0 )
         {
            barsUntilAnchorFull = 6 * optInTimePeriod;
            periodSubFull = 0.0;
            periodSumFull = 0.0;
            rw = 1.0;
            for( jFull = today - lookbackFull; jFull <= today; jFull++ )
            {
               tempReal2 = inReal[jFull];
               periodSubFull += tempReal2;
               periodSumFull += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumFull -= periodSubFull - tempReal*weightFull;
            periodSubFull += tempReal - trailingFull;
         }
         trailingFull = inReal[trailingIdxFull];
         trailingIdxFull++;
         fullOut = periodSumFull/dividerFull;

         barsUntilAnchorHalf--;
         if( barsUntilAnchorHalf <= 0 )
         {
            barsUntilAnchorHalf = 6 * halfPeriod;
            periodSubHalf = 0.0;
            periodSumHalf = 0.0;
            rw = 1.0;
            for( jHalf = today - lookbackHalf; jHalf <= today; jHalf++ )
            {
               tempReal2 = inReal[jHalf];
               periodSubHalf += tempReal2;
               periodSumHalf += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumHalf -= periodSubHalf - tempReal*weightHalf;
            periodSubHalf += tempReal - trailingHalf;
         }
         trailingHalf = inReal[trailingIdxHalf];
         trailingIdxHalf++;
         halfOut = periodSumHalf/dividerHalf;

         diffReal = 2.0*halfOut - fullOut;
         dRing[dRing_Idx] = diffReal;
         CIRCBUF_NEXT(dRing);
      }
      periodSubSqrt = 0.0;
      periodSumSqrt = 0.0;
      barsUntilAnchorSqrt = 1;
      /* Read each departing bar when it is subtracted: a value carried across
       * bars costs a register, and Java at 16 XMM registers then spills a
       * running sum every bar. Keep the steady loop's half-period sum apart
       * from the warm-up's: shared, arm64 C# copies it between two registers
       * every bar. */
      trailingIdxFull--;
      trailingIdxHalf--;
      subHalf = periodSubHalf;

      /* Steady state: one pass, three rolling WMAs. Each bar's trailing read
       * sits sqrtPeriod-2 or more slots ahead of its store, zero at periods
       * 4..8, so keep that read before the store for outReal == inReal.
       *
       * One bar that may re-anchor any stage, then a run up to the next
       * re-anchor with no counter in it.
       */
      today = startIdx;
      while( today <= endIdx )
      {
         tempReal = inReal[today];
         tempReal2 = inReal[trailingIdxFull];
         trailingIdxFull++;
         barsUntilAnchorFull--;
         if( TA_UNLIKELY(barsUntilAnchorFull <= 0) )
         {
            barsUntilAnchorFull = 6 * optInTimePeriod;
            periodSubFull = 0.0;
            periodSumFull = 0.0;
            rw = 1.0;
            for( jFull = today - lookbackFull; jFull <= today; jFull++ )
            {
               tempReal2 = inReal[jFull];
               periodSubFull += tempReal2;
               periodSumFull += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumFull -= periodSubFull - tempReal*weightFull;
            periodSubFull += tempReal - tempReal2;
         }
         fullOut = periodSumFull/dividerFull;

         tempReal2 = inReal[trailingIdxHalf];
         trailingIdxHalf++;
         barsUntilAnchorHalf--;
         if( TA_UNLIKELY(barsUntilAnchorHalf <= 0) )
         {
            barsUntilAnchorHalf = 6 * halfPeriod;
            subHalf = 0.0;
            periodSumHalf = 0.0;
            rw = 1.0;
            for( jHalf = today - lookbackHalf; jHalf <= today; jHalf++ )
            {
               tempReal2 = inReal[jHalf];
               subHalf += tempReal2;
               periodSumHalf += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumHalf -= subHalf - tempReal*weightHalf;
            subHalf += tempReal - tempReal2;
         }
         halfOut = periodSumHalf/dividerHalf;

         diffReal = 2.0*halfOut - fullOut;
         /* The outer WMA consumes a DERIVED series that is never
          * materialised, so its rescan walks the de-lag ring: the slots after
          * dRing_Idx (which holds the departing value) and diffReal are the
          * whole window. Oldest first, weight counting up from 1 -- the
          * priming order above.
          */
         barsUntilAnchorSqrt--;
         if( TA_UNLIKELY(barsUntilAnchorSqrt <= 0) )
         {
            barsUntilAnchorSqrt = 6 * sqrtPeriod;
            periodSubSqrt = 0.0;
            periodSumSqrt = 0.0;
            rw = 1.0;
            ringWalk = dRing_Idx;
            for( q = 1; q < ringSize; q++ )
            {
               ringWalk++;
               if( ringWalk >= ringSize ) ringWalk = 0;
               tempReal2 = dRing[ringWalk];
               periodSubSqrt += tempReal2;
               periodSumSqrt += tempReal2*rw;
               rw++;
            }
            periodSubSqrt += diffReal;
            periodSumSqrt += diffReal*weightSqrt;
         }
         else
         {
            periodSumSqrt -= periodSubSqrt - diffReal*weightSqrt;
            periodSubSqrt += diffReal - dRing[dRing_Idx];
         }

         dRing[dRing_Idx] = diffReal;
         CIRCBUF_NEXT(dRing);
         outReal[outIdx++] = periodSumSqrt/dividerSqrt;
         today++;

         runLength = barsUntilAnchorFull;
         if( barsUntilAnchorHalf < runLength )
            runLength = barsUntilAnchorHalf;
         if( barsUntilAnchorSqrt < runLength )
            runLength = barsUntilAnchorSqrt;
         runLength--;
         if( runLength > endIdx + 1 - today )
            runLength = endIdx + 1 - today;
         barsUntilAnchorFull -= runLength;
         barsUntilAnchorHalf -= runLength;
         barsUntilAnchorSqrt -= runLength;

         runEndIdx = today + runLength;
         while( today < runEndIdx )
         {
            tempReal = inReal[today];
            today++;

            periodSumFull -= periodSubFull - tempReal*weightFull;
            periodSubFull += tempReal - inReal[trailingIdxFull];
            trailingIdxFull++;
            fullOut = periodSumFull/dividerFull;

            periodSumHalf -= subHalf - tempReal*weightHalf;
            subHalf += tempReal - inReal[trailingIdxHalf];
            trailingIdxHalf++;
            halfOut = periodSumHalf/dividerHalf;

            diffReal = 2.0*halfOut - fullOut;
            periodSumSqrt -= periodSubSqrt - diffReal*weightSqrt;
            periodSubSqrt += diffReal - dRing[dRing_Idx];
            dRing[dRing_Idx] = diffReal;
            CIRCBUF_NEXT(dRing);
            outReal[outIdx++] = periodSumSqrt/dividerSqrt;
         }
      }

      CIRCBUF_DESTROY(dRing);
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} one bar at a time: each stage counts down per bar */
TA_RetCode hma_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int lookbackTotal, lookbackSqrt;
   int halfPeriod, sqrtPeriod, ringSize;
   int wmaStartIdx, today, outIdx;
   double dividerFull, dividerHalf, dividerSqrt;
   int trailingIdxFull, trailingIdxHalf;
   double periodSubFull, periodSumFull, trailingFull;
   double periodSubHalf, periodSumHalf, trailingHalf, subHalf;
   double periodSubSqrt, periodSumSqrt;
   double tempReal, fullOut, halfOut, diffReal;
   int jFull, jHalf, q, ringWalk, lookbackFull, lookbackHalf;
   int barsUntilAnchorFull, barsUntilAnchorHalf, barsUntilAnchorSqrt;
   double tempReal2, windowSub, windowSum;
   /* Double: an integer weight slows the Rust loop. */
   double rw;

   CIRCBUF_PROLOG(dRing,double,50);

   if( optInTimePeriod == 1 )
   {
      *outBegIdx = startIdx;
      outIdx = 0;
      today = startIdx;
      while( today <= endIdx )
         outReal[outIdx++] = inReal[today++];
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   halfPeriod = optInTimePeriod / 2;
   sqrtPeriod = (int)sqrt((double)optInTimePeriod);

   lookbackSqrt  = wma_lookback(sqrtPeriod);
   lookbackTotal = wma_lookback(optInTimePeriod) + lookbackSqrt;

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* The two price WMAs are anchored where the first de-lagged value is
    * needed: lookbackSqrt bars before the first requested output.
    * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
    */
   wmaStartIdx = startIdx - lookbackSqrt;

   dividerFull = (double)optInTimePeriod*(optInTimePeriod+1)/2.0;

   /* Each WMA stage counts its first bar as due for a re-anchor, as TA_WMA
    * does: the window scan also primes the totals.
    */
   lookbackFull = optInTimePeriod - 1;
   periodSubFull = 0.0;
   periodSumFull = 0.0;
   trailingIdxFull = wmaStartIdx - lookbackFull;
   barsUntilAnchorFull = 1;
   trailingFull = 0.0;

   outIdx = 0;

   /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
    * param so the stream analyzer sees a param-pure dual-mode split. */
   if( (optInTimePeriod == 2) || (optInTimePeriod == 3) )
   {
      /* Degenerate regime, optInTimePeriod 2 or 3 only: halfPeriod and
       * sqrtPeriod are both 1, and a period-1 WMA is the identity (TA_WMA's
       * own short-circuit). The whole formula collapses to
       *    HMA[t] = 2*price[t] - WMA(price, n)[t]
       * with no de-lag ring at all. In-place note: the output store lands on
       * the SAME slot the trailing read just consumed (zero margin), so the
       * read stays ordered before the store.
       */
      for( today = startIdx; today <= endIdx; today++ )
      {
         tempReal = inReal[today];
         barsUntilAnchorFull--;
         if( barsUntilAnchorFull <= 0 )
         {
            barsUntilAnchorFull = 6 * optInTimePeriod;
            periodSubFull = 0.0;
            periodSumFull = 0.0;
            rw = 1.0;
            for( jFull = today - lookbackFull; jFull <= today; jFull++ )
            {
               tempReal2 = inReal[jFull];
               periodSubFull += tempReal2;
               periodSumFull += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumFull -= periodSubFull - tempReal*optInTimePeriod;
            periodSubFull += tempReal - trailingFull;
         }
         trailingFull = inReal[trailingIdxFull];
         trailingIdxFull++;
         fullOut = periodSumFull/dividerFull;
         outReal[outIdx++] = 2.0*tempReal - fullOut;
      }
   }
   else
   {
      /* General regime: optInTimePeriod >= 4, so halfPeriod >= 2 and
       * sqrtPeriod >= 2 -- no period-1 special cases below this point.
       */
      dividerHalf = (double)halfPeriod*(halfPeriod+1)/2.0;
      dividerSqrt = (double)sqrtPeriod*(sqrtPeriod+1)/2.0;

      lookbackHalf = halfPeriod - 1;
      periodSubHalf = 0.0;
      periodSumHalf = 0.0;
      trailingIdxHalf = wmaStartIdx - lookbackHalf;
      barsUntilAnchorHalf = 1;
      trailingHalf = 0.0;

      /* The de-lagged value computed at bar t leaves the outer WMA's window
       * sqrtPeriod bars later, so a single-cursor ring of sqrtPeriod slots
       * still holds it when it leaves: subtract the slot, overwrite it with
       * the current value, advance. The warm-up leaves the last slot unfilled;
       * the first bar re-anchors and never subtracts it.
       */
      ringSize = sqrtPeriod;
      CIRCBUF_INIT(dRing,double,ringSize);
      dRing[ringSize-1] = 0.0;

      /* Warm-up: the sqrtPeriod-1 de-lagged values before the first output
       * fill the ring, which the outer WMA's first re-anchor then reads.
       */
      for( today = wmaStartIdx; today < startIdx; today++ )
      {
         tempReal = inReal[today];
         barsUntilAnchorFull--;
         if( barsUntilAnchorFull <= 0 )
         {
            barsUntilAnchorFull = 6 * optInTimePeriod;
            periodSubFull = 0.0;
            periodSumFull = 0.0;
            rw = 1.0;
            for( jFull = today - lookbackFull; jFull <= today; jFull++ )
            {
               tempReal2 = inReal[jFull];
               periodSubFull += tempReal2;
               periodSumFull += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumFull -= periodSubFull - tempReal*optInTimePeriod;
            periodSubFull += tempReal - trailingFull;
         }
         trailingFull = inReal[trailingIdxFull];
         trailingIdxFull++;
         fullOut = periodSumFull/dividerFull;

         barsUntilAnchorHalf--;
         if( barsUntilAnchorHalf <= 0 )
         {
            barsUntilAnchorHalf = 6 * halfPeriod;
            periodSubHalf = 0.0;
            periodSumHalf = 0.0;
            rw = 1.0;
            for( jHalf = today - lookbackHalf; jHalf <= today; jHalf++ )
            {
               tempReal2 = inReal[jHalf];
               periodSubHalf += tempReal2;
               periodSumHalf += tempReal2*rw;
               rw++;
            }
         }
         else
         {
            periodSumHalf -= periodSubHalf - tempReal*halfPeriod;
            periodSubHalf += tempReal - trailingHalf;
         }
         trailingHalf = inReal[trailingIdxHalf];
         trailingIdxHalf++;
         halfOut = periodSumHalf/dividerHalf;

         diffReal = 2.0*halfOut - fullOut;
         dRing[dRing_Idx] = diffReal;
         CIRCBUF_NEXT(dRing);
      }
      periodSubSqrt = 0.0;
      periodSumSqrt = 0.0;
      barsUntilAnchorSqrt = 1;
      /* Read each departing bar when it is subtracted: a value carried across
       * bars costs a register, and Java at 16 XMM registers then spills a
       * running sum every bar. Keep the steady loop's half-period sum apart
       * from the warm-up's: shared, arm64 C# copies it between two registers
       * every bar. */
      trailingIdxFull--;
      trailingIdxHalf--;
      subHalf = periodSubHalf;

      /* Steady state: one pass, three rolling WMAs. Each bar's trailing read
       * sits sqrtPeriod-2 or more slots ahead of its store, zero at periods
       * 4..8, so keep that read before the store for outReal == inReal.
       */
      for( today = startIdx; today <= endIdx; today++ )
      {
         tempReal = inReal[today];
         tempReal2 = inReal[trailingIdxFull];
         trailingIdxFull++;
         barsUntilAnchorFull--;
         if( TA_UNLIKELY(barsUntilAnchorFull <= 0) )
         {
            barsUntilAnchorFull = 6 * optInTimePeriod;
            /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
             * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
             */
            windowSub = 0.0;
            windowSum = 0.0;
            rw = 1.0;
            for( jFull = today - lookbackFull; jFull <= today; jFull++ )
            {
               tempReal2 = inReal[jFull];
               windowSub += tempReal2;
               windowSum += tempReal2*rw;
               rw++;
            }
            periodSubFull = windowSub;
            periodSumFull = windowSum;
         }
         else
         {
            /* Each stage steps its total itself and divides a copy: a C# stream
             * reloads a total it divides after this branch, and a stepped copy
             * lengthens the open loop's chain.
             */
            periodSumFull -= periodSubFull - tempReal*optInTimePeriod;
            windowSum = periodSumFull;
            periodSubFull += tempReal - tempReal2;
         }
         fullOut = windowSum/dividerFull;

         tempReal2 = inReal[trailingIdxHalf];
         trailingIdxHalf++;
         barsUntilAnchorHalf--;
         if( TA_UNLIKELY(barsUntilAnchorHalf <= 0) )
         {
            barsUntilAnchorHalf = 6 * halfPeriod;
            windowSub = 0.0;
            windowSum = 0.0;
            rw = 1.0;
            for( jHalf = today - lookbackHalf; jHalf <= today; jHalf++ )
            {
               tempReal2 = inReal[jHalf];
               windowSub += tempReal2;
               windowSum += tempReal2*rw;
               rw++;
            }
            subHalf = windowSub;
            periodSumHalf = windowSum;
         }
         else
         {
            periodSumHalf -= subHalf - tempReal*halfPeriod;
            windowSum = periodSumHalf;
            subHalf += tempReal - tempReal2;
         }
         halfOut = windowSum/dividerHalf;

         diffReal = 2.0*halfOut - fullOut;
         /* The outer WMA consumes a DERIVED series that is never
          * materialised, so its rescan walks the de-lag ring: the slots after
          * dRing_Idx (which holds the departing value) and diffReal are the
          * whole window. Oldest first, weight counting up from 1 -- the
          * priming order above.
          */
         barsUntilAnchorSqrt--;
         if( TA_UNLIKELY(barsUntilAnchorSqrt <= 0) )
         {
            barsUntilAnchorSqrt = 6 * sqrtPeriod;
            windowSub = 0.0;
            windowSum = 0.0;
            rw = 1.0;
            ringWalk = dRing_Idx;
            for( q = 1; q < ringSize; q++ )
            {
               ringWalk++;
               if( ringWalk >= ringSize ) ringWalk = 0;
               tempReal2 = dRing[ringWalk];
               windowSub += tempReal2;
               windowSum += tempReal2*rw;
               rw++;
            }
            windowSub += diffReal;
            windowSum += diffReal*sqrtPeriod;
            periodSubSqrt = windowSub;
            periodSumSqrt = windowSum;
         }
         else
         {
            periodSumSqrt -= periodSubSqrt - diffReal*sqrtPeriod;
            windowSum = periodSumSqrt;
            periodSubSqrt += diffReal - dRing[dRing_Idx];
         }

         dRing[dRing_Idx] = diffReal;
         CIRCBUF_NEXT(dRing);
         outReal[outIdx++] = windowSum/dividerSqrt;
      }

      CIRCBUF_DESTROY(dRing);
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
