/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  082426 MF,CC Fix #255. Re-anchor the running sums: every 32*period bars,
 *               and on the bar a large value leaves the window.
 *  121226 MF,CC Fix #692. Faster: each total changes in one step per bar.
 *  121226 MF,CC Streaming: rebuild the totals in locals (MSVC miscompile).
 *
 */

int wma_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode wma(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int inIdx, outIdx, i, trailingIdx;
   int j, runEndIdx;
   double periodSum, periodSub, tempReal, trailingValue, weight, newestWeight, divider;
   int lookbackTotal;

   lookbackTotal = optInTimePeriod-1;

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

   /* To make the rest more efficient, handle exception
    * case where the user is asking for a period of '1'.
    * In that case outputs equals inputs for the requested
    * range.
    */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;

      /* Element loop, not a block copy: the C single-precision variant reads a
       * float array, so a double-sized byte copy would reinterpret and
       * over-read it (#137). Forward order keeps the in-place case correct (#94).
       */
      inIdx = startIdx;
      for( i = 0; i < *outNBElement; i++ )
         outReal[i] = inReal[inIdx++];

      return TA_SUCCESS;
   }

   /* Weighted denominator 1+2+...+n = n(n+1)/2. Computed in double: the
    * int product n*(n+1) overflows int32 at n>=46341 (#142).
    */
   newestWeight = (double)optInTimePeriod;
   divider = (double)optInTimePeriod*(optInTimePeriod+1)/2.0;

   /* periodSum is the weighted sum (oldest bar 1, newest bar optInTimePeriod)
    * and periodSub the plain sum of the same window. One bar forward, every
    * weight drops by one, which takes periodSub off periodSum, and the new bar
    * enters at full weight.
    *
    * Keep each total's two changes in one parenthesised step: two additions in
    * a row on a total cap the loop's speed. Keep one step a subtraction and the
    * other an addition: clang packs two like ones into a vector register, which
    * makes each total wait for the other. Do not multiply by 1/divider: the
    * average of a flat 100 is then 100.00000000000001.
    */
   outIdx      = 0;
   trailingIdx = startIdx - lookbackTotal;
   inIdx       = startIdx;

   while( inIdx <= endIdx )
   {
      /* Build both totals from the window, at the first bar and again every
       * 6*optInTimePeriod bars: each bar's rounding stays in the totals until
       * the next rebuild, so without it the error grows with the length of the
       * call (#255).
       *
       * Safe when outReal is inReal: the window starts at or after outIdx.
       */
      periodSub = 0.0;
      periodSum = 0.0;
      weight = 1.0;
      for( j = inIdx - lookbackTotal; j <= inIdx; j++ )
      {
         tempReal = inReal[j];
         periodSub += tempReal;
         periodSum += tempReal*weight;
         weight++;
      }
      runEndIdx = inIdx + 6*optInTimePeriod - 1;
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;

      /* Read each departing bar before the store: at outReal == inReal it can
       * be the same slot.
       */
      trailingValue = inReal[trailingIdx++];
      outReal[outIdx++] = periodSum/divider;
      inIdx++;

      while( inIdx <= runEndIdx )
      {
         tempReal = inReal[inIdx++];
         periodSum -= periodSub - tempReal*newestWeight;
         periodSub += tempReal - trailingValue;
         trailingValue = inReal[trailingIdx++];
         outReal[outIdx++] = periodSum/divider;
      }
   }

   /* Set output limits. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} one bar at a time: the rebuild is counted down per bar */
TA_RetCode wma_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int inIdx, outIdx, i, trailingIdx;
   int j, barsUntilAnchor;
   /* Keep periodSub and trailingValue apart in this list: it orders the C
    * handle, and side by side gcc loads the two as one 16-byte value the last
    * bar stored as two, which stalls every Update.
    */
   double trailingValue, periodSum, periodSub, tempReal, weight, divider;
   double windowSub, windowSum;
   int lookbackTotal;

   lookbackTotal = optInTimePeriod-1;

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

   /* To make the rest more efficient, handle exception
    * case where the user is asking for a period of '1'.
    * In that case outputs equals inputs for the requested
    * range.
    */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;

      /* Element loop, not a block copy: the C single-precision variant reads a
       * float array, so a double-sized byte copy would reinterpret and
       * over-read it (#137). Forward order keeps the in-place case correct (#94).
       */
      inIdx = startIdx;
      for( i = 0; i < *outNBElement; i++ )
         outReal[i] = inReal[inIdx++];

      return TA_SUCCESS;
   }

   /* Weighted denominator 1+2+...+n = n(n+1)/2. Computed in double: the
    * int product n*(n+1) overflows int32 at n>=46341 (#142).
    */
   divider = (double)optInTimePeriod*(optInTimePeriod+1)/2.0;

   outIdx      = 0;
   trailingIdx = startIdx - lookbackTotal;
   inIdx       = startIdx;

   periodSum = periodSub = trailingValue = 0.0;

   /* The first bar counts as due: the window scan below also primes the totals. */
   barsUntilAnchor = 1;

   while( inIdx <= endIdx )
   {
      barsUntilAnchor--;
      if( TA_UNLIKELY(barsUntilAnchor <= 0) )
      {
         barsUntilAnchor = 6 * optInTimePeriod;
         /* Sum into locals: in a stream the totals are handle fields, and MSVC 19.44
          * to 19.51 (x64, /O2) then reads 0 back when the loop count is a multiple of 4.
          */
         windowSub = 0.0;
         windowSum = 0.0;
         weight = 1.0;
         for( j = inIdx - lookbackTotal; j <= inIdx; j++ )
         {
            tempReal = inReal[j];
            windowSub += tempReal;
            windowSum += tempReal*weight;
            weight++;
         }
         periodSub = windowSub;
         periodSum = windowSum;
      }
      else
      {
         tempReal = inReal[inIdx];
         /* Step the total itself and divide a copy: a C# stream reloads a total
          * it divides after this branch, and a stepped copy lengthens the open
          * loop's chain.
          */
         periodSum -= periodSub - tempReal*optInTimePeriod;
         windowSum = periodSum;
         periodSub += tempReal - trailingValue;
      }

      /* Read before the store below: at outReal == inReal it can be the same slot. */
      trailingValue = inReal[trailingIdx];
      trailingIdx++;

      outReal[outIdx++] = windowSum/divider;
      inIdx++;
   }

   /* Set output limits. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
