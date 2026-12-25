/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AC       Angelo Ciceri
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120906 AC   Creation (equal to MINMAX but outputs index)
 *  100526 MF,CC A tie names the newest bar from any start (#503)
 *  122326 MF,CC C and Rust batch run a block scan that carries the index
 */

int minmaxindex_lookback(int optInTimePeriod)
{
   return (optInTimePeriod-1);
}

TA_RetCode minmaxindex(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   int outMinIdx[],
   int outMaxIdx[])
{
   double highest, lowest, tmpHigh, tmpLow;
   int outIdx, nbInitialElementNeeded;
   int trailingIdx, today, i, highestIdx, lowestIdx;

   /* Identify the minimum number of price bar needed
    * to identify at least one output over the specified
    * period.
    */
   nbInitialElementNeeded = (optInTimePeriod-1);

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < nbInitialElementNeeded )
      startIdx = nbInitialElementNeeded;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Proceed with the calculation for the requested range.
    * (The integer outputs can never share the real input's buffer —
    * different element type; issue #130.)
    */
   outIdx = 0;
   today       = startIdx;
   trailingIdx = startIdx-nbInitialElementNeeded;
   highestIdx  = -1;
   highest     = 0.0;
   lowestIdx   = -1;
   lowest      = 0.0;

   while( today <= endIdx )
   {
      tmpLow = tmpHigh = inReal[today];

      if( highestIdx < trailingIdx )
      {
         highestIdx = trailingIdx;
         highest = inReal[highestIdx];
         i = highestIdx;
         TA_UNROLL(4)
         while( ++i<=today )
         {
            tmpHigh = inReal[i];
            if( tmpHigh >= highest )
            {
               highestIdx = i;
               highest = tmpHigh;
            }
         }
      }
      else if( tmpHigh >= highest )
      {
         highestIdx = today;
         highest = tmpHigh;
      }

      if( lowestIdx < trailingIdx )
      {
         lowestIdx = trailingIdx;
         lowest = inReal[lowestIdx];
         i = lowestIdx;
         TA_UNROLL(4)
         while( ++i<=today )
         {
            tmpLow = inReal[i];
            if( tmpLow <= lowest )
            {
               lowestIdx = i;
               lowest = tmpLow;
            }
         }
      }
      else if( tmpLow <= lowest )
      {
         lowestIdx = today;
         lowest = tmpLow;
      }

      outMaxIdx[outIdx] = highestIdx;
      outMinIdx[outIdx] = lowestIdx;
      outIdx++;
      trailingIdx++;
      today++;
   }

   /* Keep the outBegIdx relative to the
    * caller input before returning.
    */
   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,C} a block scan that carries the index: a fixed number of comparisons per bar */
/* PRAGMA TA_ALT={BATCH,RUST} */
TA_RetCode minmaxindex_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   int outMinIdx[],
   int outMaxIdx[])
{
   CIRCBUF_PROLOG(sufHighestIdx,int,30);
   CIRCBUF_PROLOG(sufLowestIdx,int,30);
   double highest, lowest, tmpHigh, tmpLow;
   int outIdx, lookbackTotal, today, blockStart, blockEnd, nbSuffix, i;
   int highestIdx, lowestIdx, windowHighIdx, windowLowIdx;

   lookbackTotal = optInTimePeriod-1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   outIdx = 0;
   today = startIdx;
   blockStart = startIdx-lookbackTotal;

   /* A short window costs less rescanned. */
   if( optInTimePeriod < 5 )
   {
      highestIdx = -1;
      highest = 0.0;
      lowestIdx = -1;
      lowest = 0.0;
      while( today <= endIdx )
      {
         tmpLow = tmpHigh = inReal[today];
         if( highestIdx < blockStart )
         {
            highestIdx = today;
            highest = tmpHigh;
            i = today;
            TA_UNROLL(4)
            while( i > blockStart )
            {
               i--;
               tmpHigh = inReal[i];
               if( tmpHigh > highest )
               {
                  highestIdx = i;
                  highest = tmpHigh;
               }
            }
         }
         else if( tmpHigh >= highest )
         {
            highestIdx = today;
            highest = tmpHigh;
         }

         if( lowestIdx < blockStart )
         {
            lowestIdx = today;
            lowest = tmpLow;
            i = today;
            TA_UNROLL(4)
            while( i > blockStart )
            {
               i--;
               tmpLow = inReal[i];
               if( tmpLow < lowest )
               {
                  lowestIdx = i;
                  lowest = tmpLow;
               }
            }
         }
         else if( tmpLow <= lowest )
         {
            lowestIdx = today;
            lowest = tmpLow;
         }

         outMaxIdx[outIdx] = highestIdx;
         outMinIdx[outIdx] = lowestIdx;
         outIdx++;
         blockStart++;
         today++;
      }
      *outBegIdx    = startIdx;
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   /* A suffix is read by a later bar of the block only: a call of few bars
    * needs few, and no allocation.
    */
   nbSuffix = endIdx-startIdx;
   if( nbSuffix > lookbackTotal )
      nbSuffix = lookbackTotal;
   CIRCBUF_INIT( sufHighestIdx, int, nbSuffix+1 );
   CIRCBUF_INIT( sufLowestIdx, int, nbSuffix+1 );

   while( today <= endIdx )
   {
      /* Newest bar first with a strict compare here, oldest first below with a
       * tie taken: the index is always that of the newest of equal bars.
       */
      i = today;
      highestIdx = i;
      highest = inReal[i];
      lowestIdx = i;
      lowest = inReal[i];
      nbSuffix = endIdx-today;
      if( nbSuffix > lookbackTotal )
         nbSuffix = lookbackTotal;
      blockEnd = today+nbSuffix;
      TA_UNROLL(4)
      while( i > blockStart+nbSuffix )
      {
         i--;
         tmpHigh = inReal[i];
         if( tmpHigh > highest )
         {
            highestIdx = i;
            highest = tmpHigh;
         }
         tmpLow = inReal[i];
         if( tmpLow < lowest )
         {
            lowestIdx = i;
            lowest = tmpLow;
         }
      }
      sufHighestIdx[nbSuffix] = highestIdx;
      sufLowestIdx[nbSuffix] = lowestIdx;
      TA_UNROLL(4)
      while( i > blockStart )
      {
         i--;
         tmpHigh = inReal[i];
         if( tmpHigh > highest )
         {
            highestIdx = i;
            highest = tmpHigh;
         }
         tmpLow = inReal[i];
         if( tmpLow < lowest )
         {
            lowestIdx = i;
            lowest = tmpLow;
         }
         sufHighestIdx[i - blockStart] = highestIdx;
         sufLowestIdx[i - blockStart] = lowestIdx;
      }

      outMaxIdx[outIdx] = highestIdx;
      outMinIdx[outIdx] = lowestIdx;
      outIdx++;
      blockStart = today+1;
      today++;
      if( today <= blockEnd )
      {
         highestIdx = today;
         highest = inReal[today];
         lowestIdx = today;
         lowest = inReal[today];
         i = 1;
         while( today <= blockEnd )
         {
            tmpHigh = inReal[today];
            highest = tmpHigh > highest ? tmpHigh : highest;
            highestIdx = highest > tmpHigh ? highestIdx : today;
            tmpLow = inReal[today];
            lowest = tmpLow < lowest ? tmpLow : lowest;
            lowestIdx = lowest < tmpLow ? lowestIdx : today;
            windowHighIdx = sufHighestIdx[i];
            windowHighIdx = highest < inReal[windowHighIdx] ? windowHighIdx : highestIdx;
            windowLowIdx = sufLowestIdx[i];
            windowLowIdx = lowest > inReal[windowLowIdx] ? windowLowIdx : lowestIdx;
            outMaxIdx[outIdx] = windowHighIdx;
            outMinIdx[outIdx] = windowLowIdx;
            outIdx++;
            i++;
            today++;
         }
      }
   }

   CIRCBUF_DESTROY(sufHighestIdx);
   CIRCBUF_DESTROY(sufLowestIdx);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
