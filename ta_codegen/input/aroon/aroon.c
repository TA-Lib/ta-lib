/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AM       Adrian Michel <michel@pacbell.net>
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120802 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  050703 MF   Fix algorithm base on Adrian Michel bug report #748163
 *  122326 MF,CC C and Rust batch run a block scan that carries the index
 */

int aroon_lookback(int optInTimePeriod)
{
   return optInTimePeriod;
}

TA_RetCode aroon(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outAroonDown[],
   double outAroonUp[])
{
   double lowest, highest, tmp, factor;
   int outIdx;
   int trailingIdx, lowestIdx, highestIdx, today, i;

   /* This function is using a speed optimized algorithm
    * for the min/max logic.
    *
    * You might want to first look at how TA_MIN/TA_MAX works
    * and this function will become easier to understand.
    */

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < optInTimePeriod )
      startIdx = optInTimePeriod;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Proceed with the calculation for the requested range.
    * Note that this algorithm allows the input and
    * output to be the same buffer.
    */
   outIdx = 0;
   today       = startIdx;
   trailingIdx = startIdx-optInTimePeriod;
   lowestIdx   = -1;
   highestIdx  = -1;
   lowest      = 0.0;
   highest     = 0.0;
   factor      = (double)100.0/(double)optInTimePeriod;

   while( today <= endIdx )
   {
      /* Keep track of the lowestIdx */
      tmp = inLow[today];
      if( lowestIdx < trailingIdx )
      {
         lowestIdx = trailingIdx;
         lowest = inLow[lowestIdx];
         i = lowestIdx;
         TA_UNROLL(4)
         while( ++i<=today )
         {
            tmp = inLow[i];
            if( tmp <= lowest )
            {
               lowestIdx = i;
               lowest = tmp;
            }
         }
      }
      else if( tmp <= lowest )
      {
         lowestIdx = today;
         lowest    = tmp;
      }

      /* Keep track of the highestIdx */
      tmp = inHigh[today];
      if( highestIdx < trailingIdx )
      {
         highestIdx = trailingIdx;
         highest = inHigh[highestIdx];
         i = highestIdx;
         TA_UNROLL(4)
         while( ++i<=today )
         {
            tmp = inHigh[i];
            if( tmp >= highest )
            {
               highestIdx = i;
               highest = tmp;
            }
         }
      }
      else if( tmp >= highest )
      {
         highestIdx = today;
         highest = tmp;
      }

      /* Note: Do not forget that input and output buffer can be the same,
       *       so writing to the output is the last thing being done here.
       */
      outAroonUp[outIdx] = factor*(optInTimePeriod-(today-highestIdx));
      outAroonDown[outIdx] = factor*(optInTimePeriod-(today-lowestIdx));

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
TA_RetCode aroon_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outAroonDown[],
   double outAroonUp[])
{
   CIRCBUF_PROLOG(sufHighestIdx,int,30);
   CIRCBUF_PROLOG(sufLowestIdx,int,30);
   double highest, lowest, tmpHigh, tmpLow, factor;
   int outIdx, lookbackTotal, today, blockStart, blockEnd, nbSuffix, i;
   int highestIdx, lowestIdx, windowHighIdx, windowLowIdx;

   lookbackTotal = optInTimePeriod;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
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

   outIdx = 0;
   today = startIdx;
   blockStart = startIdx-lookbackTotal;
   factor = (double)100.0/(double)optInTimePeriod;

   while( today <= endIdx )
   {
      /* Newest bar first with a strict compare here, oldest first below with a
       * tie taken: the index is always that of the newest of equal bars.
       */
      i = today;
      highestIdx = i;
      highest = inHigh[i];
      lowestIdx = i;
      lowest = inLow[i];
      nbSuffix = endIdx-today;
      if( nbSuffix > lookbackTotal )
         nbSuffix = lookbackTotal;
      blockEnd = today+nbSuffix;
      TA_UNROLL(4)
      while( i > blockStart+nbSuffix )
      {
         i--;
         tmpHigh = inHigh[i];
         if( tmpHigh > highest )
         {
            highestIdx = i;
            highest = tmpHigh;
         }
         tmpLow = inLow[i];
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
         tmpHigh = inHigh[i];
         if( tmpHigh > highest )
         {
            highestIdx = i;
            highest = tmpHigh;
         }
         tmpLow = inLow[i];
         if( tmpLow < lowest )
         {
            lowestIdx = i;
            lowest = tmpLow;
         }
         sufHighestIdx[i - blockStart] = highestIdx;
         sufLowestIdx[i - blockStart] = lowestIdx;
      }

      outAroonUp[outIdx] = factor*(optInTimePeriod-(today-highestIdx));
      outAroonDown[outIdx] = factor*(optInTimePeriod-(today-lowestIdx));
      outIdx++;
      blockStart = today+1;
      today++;
      if( today <= blockEnd )
      {
         highestIdx = today;
         highest = inHigh[today];
         lowestIdx = today;
         lowest = inLow[today];
         i = 1;
         while( today <= blockEnd )
         {
            tmpHigh = inHigh[today];
            highest = tmpHigh > highest ? tmpHigh : highest;
            highestIdx = highest > tmpHigh ? highestIdx : today;
            tmpLow = inLow[today];
            lowest = tmpLow < lowest ? tmpLow : lowest;
            lowestIdx = lowest < tmpLow ? lowestIdx : today;
            windowHighIdx = sufHighestIdx[i];
            windowHighIdx = highest < inHigh[windowHighIdx] ? windowHighIdx : highestIdx;
            windowLowIdx = sufLowestIdx[i];
            windowLowIdx = lowest > inLow[windowLowIdx] ? windowLowIdx : lowestIdx;
            /* In place, a write lands on a bar older than every index still to be read. */
            outAroonUp[outIdx] = factor*(optInTimePeriod-(today-windowHighIdx));
            outAroonDown[outIdx] = factor*(optInTimePeriod-(today-windowLowIdx));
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
