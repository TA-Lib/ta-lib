/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090526 KL     First version (issue #342).
 *  090326 MF     Drop optInLag; the window ends at the current bar.
 *  122326 MF,CC  Batch runs the block scan of MIDPRICE, except in Go and
 *                TypeScript.
 */

int donchian_lookback(int optInTimePeriod)
{
   return optInTimePeriod-1;
}

TA_RetCode donchian(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   CIRCBUF_PROLOG(sufHighest,double,30);
   CIRCBUF_PROLOG(preHighest,double,30);
   CIRCBUF_PROLOG(sufLowest,double,30);
   CIRCBUF_PROLOG(preLowest,double,30);
   double lowest, highest, tmpLow, tmpHigh;
   int outIdx, nbInitialElementNeeded;
   int today, i, blockStart, nAvail, nbSuffix, m, blockNext;

   /* Donchian Channels over the optInTimePeriod bars ending at the current
    * bar:
    *
    *    Upper  = Highest High of the window
    *    Lower  = Lowest  Low  of the window
    *    Middle = (Upper + Lower) / 2
    *
    * The window includes the current bar, matching every other library and
    * charting platform. A breakout rule compares the current bar against the
    * PREVIOUS bar's band, which is where the one-bar offset belongs.
    *
    * Upper/Middle/Lower are bit-identical to MAX(high,N)/MIDPRICE(N)/MIN(low,N).
    */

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
    * Same block scan as MIDPRICE: every scratch array holds copies, so input
    * and output may alias.
    */
   outIdx = 0;
   today = startIdx;

   /* A short window, or one bar, costs less rescanned. */
   if( optInTimePeriod < 5 || startIdx == endIdx )
   {
      while( today <= endIdx )
      {
         i = today;
         highest = inHigh[i];
         lowest = inLow[i];
         while( i > today-nbInitialElementNeeded )
         {
            i--;
            tmpHigh = inHigh[i];
            if( tmpHigh > highest )
            {
               highest = tmpHigh;
            }
            tmpLow = inLow[i];
            if( tmpLow < lowest )
            {
               lowest = tmpLow;
            }
         }
         outRealUpperBand[outIdx]  = highest;
         outRealLowerBand[outIdx]  = lowest;
         outRealMiddleBand[outIdx] = (highest+lowest)/2.0;
         outIdx++;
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
   if( nbSuffix > nbInitialElementNeeded )
      nbSuffix = nbInitialElementNeeded;
   CIRCBUF_INIT( sufHighest, double, nbSuffix+1 );
   CIRCBUF_INIT( preHighest, double, nbSuffix+1 );
   CIRCBUF_INIT( sufLowest, double, nbSuffix+1 );
   CIRCBUF_INIT( preLowest, double, nbSuffix+1 );

   blockStart = startIdx-nbInitialElementNeeded;

   while( today <= endIdx )
   {
      i = blockStart + optInTimePeriod - 1;
      highest = inHigh[i];
      lowest = inLow[i];
      nbSuffix = endIdx-today;
      if( nbSuffix > nbInitialElementNeeded )
         nbSuffix = nbInitialElementNeeded;
      TA_UNROLL(4)
      while( i > blockStart+nbSuffix )
      {
         i--;
         tmpHigh = inHigh[i];
         if( tmpHigh > highest )
         {
            highest = tmpHigh;
         }
         tmpLow = inLow[i];
         if( tmpLow < lowest )
         {
            lowest = tmpLow;
         }
      }
      sufHighest[nbSuffix] = highest;
      sufLowest[nbSuffix] = lowest;
      TA_UNROLL(4)
      while( i > blockStart )
      {
         i--;
         tmpHigh = inHigh[i];
         if( tmpHigh > highest )
         {
            highest = tmpHigh;
         }
         tmpLow = inLow[i];
         if( tmpLow < lowest )
         {
            lowest = tmpLow;
         }
         sufHighest[i - blockStart] = highest;
         sufLowest[i - blockStart] = lowest;
      }

      outRealUpperBand[outIdx]  = highest;
      outRealLowerBand[outIdx]  = lowest;
      outRealMiddleBand[outIdx] = (highest+lowest)/2.0;
      outIdx++;
      today++;
      if( today <= endIdx )
      {
         blockNext = blockStart + optInTimePeriod;
         nAvail = endIdx - blockNext + 1;
         if( nAvail > optInTimePeriod - 1 )
         {
            nAvail = optInTimePeriod - 1;
         }
         highest = inHigh[blockNext];
         lowest = inLow[blockNext];
         preHighest[0] = highest;
         preLowest[0] = lowest;
         i = 1;
         TA_UNROLL(4)
         while( i < nAvail )
         {
            tmpHigh = inHigh[blockNext + i];
            if( tmpHigh > highest )
            {
               highest = tmpHigh;
            }
            tmpLow = inLow[blockNext + i];
            if( tmpLow < lowest )
            {
               lowest = tmpLow;
            }
            preHighest[i] = highest;
            preLowest[i] = lowest;
            i++;
         }

         m = 1;
         while( m <= nAvail )
         {
            highest = sufHighest[m];
            if( preHighest[m - 1] > highest )
            {
               highest = preHighest[m - 1];
            }
            lowest = sufLowest[m];
            if( preLowest[m - 1] < lowest )
            {
               lowest = preLowest[m - 1];
            }
            outRealUpperBand[outIdx]  = highest;
            outRealLowerBand[outIdx]  = lowest;
            outRealMiddleBand[outIdx] = (highest+lowest)/2.0;
            outIdx++;
            m++;
         }
         today = today + nAvail;
      }
      blockStart = blockStart + optInTimePeriod;
   }

   CIRCBUF_DESTROY(sufHighest);
   CIRCBUF_DESTROY(preHighest);
   CIRCBUF_DESTROY(sufLowest);
   CIRCBUF_DESTROY(preLowest);

   /* Keep the outBegIdx relative to the
    * caller input before returning.
    */
   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} the window as a ring of block extremes: no rescan when one drops out */
TA_RetCode donchian_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   CIRCBUF_PROLOG(hhBuf,double,30);
   CIRCBUF_PROLOG(llBuf,double,30);
   double preHi, preLo;
   double lowest, highest, tempReal, hhPre, hhRest, sufHi, llPre, llRest;
   double sufLo, tempHT, tempLT;
   int outIdx, nbInitialElementNeeded, today, ip, lastP;

   nbInitialElementNeeded = (optInTimePeriod-1);

   if( startIdx < nbInitialElementNeeded )
      startIdx = nbInitialElementNeeded;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   outIdx = 0;
   today = startIdx;

   /* Two pieces per window, both in the ring: the slots still to be replaced
    * hold the extreme of everything from that bar to the end of its block, and
    * the running extreme covers the bars of the block in progress. Each bar
    * leaves the extreme of the next window less its newest bar, which is all
    * the next output needs. The ring starts on a block boundary, holding the
    * bars before the first.
    */
   CIRCBUF_INIT(hhBuf,double,optInTimePeriod);
   CIRCBUF_INIT(llBuf,double,optInTimePeriod);
   lastP = optInTimePeriod - 1;
   hhPre = -1.7976931348623157e308;
   llPre = 1.7976931348623157e308;
   sufHi = inHigh[today-1];
   sufLo = inLow[today-1];
   ip = lastP;
   while( ip > 0 )
   {
      tempReal = inHigh[today+ip-1-lastP];
      if( tempReal > sufHi )
         sufHi = tempReal;
      hhBuf[ip] = sufHi;
      tempReal = inLow[today+ip-1-lastP];
      if( tempReal < sufLo )
         sufLo = tempReal;
      llBuf[ip] = sufLo;
      ip--;
   }
   hhRest = sufHi;
   llRest = sufLo;

   while( today <= endIdx )
   {
      tempHT = inHigh[today];
      tempLT = inLow[today];
      highest = hhRest;
      if( tempHT > highest )
         highest = tempHT;
      lowest = llRest;
      if( tempLT < lowest )
         lowest = tempLT;

      outRealUpperBand[outIdx]  = highest;
      outRealLowerBand[outIdx]  = lowest;
      outRealMiddleBand[outIdx] = (highest+lowest)/2.0;
      outIdx++;
      preHi = hhPre;
      if( tempHT > preHi )
         preHi = tempHT;
      preLo = llPre;
      if( tempLT < preLo )
         preLo = tempLT;
      hhPre = preHi;
      llPre = preLo;
      hhBuf[hhBuf_Idx] = tempHT;
      llBuf[hhBuf_Idx] = tempLT;
      CIRCBUF_NEXT(hhBuf);
      ip = hhBuf_Idx < lastP ? hhBuf_Idx + 1 : 0;
      sufHi = hhBuf[ip];
      if( preHi > sufHi )
         sufHi = preHi;
      sufLo = llBuf[ip];
      if( preLo < sufLo )
         sufLo = preLo;
      if( hhBuf_Idx == 0 )
      {
         sufHi = hhBuf[lastP];
         sufLo = llBuf[lastP];
         ip = lastP;
         while( ip > 1 )
         {
            ip--;
            tempReal = hhBuf[ip];
            if( tempReal > sufHi )
               sufHi = tempReal;
            hhBuf[ip] = sufHi;
            tempReal = llBuf[ip];
            if( tempReal < sufLo )
               sufLo = tempReal;
            llBuf[ip] = sufLo;
         }
         hhPre = -1.7976931348623157e308;
         llPre = 1.7976931348623157e308;
      }
      hhRest = sufHi;
      llRest = sufLo;
      today++;
   }

   CIRCBUF_DESTROY(hhBuf);
   CIRCBUF_DESTROY(llBuf);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,TS} the rescan: the ring is slower here */
/* PRAGMA TA_ALT={BATCH,GO} Go compiles the block scan's picks to branches */
/* PRAGMA TA_ALT={BATCH,TS} V8 runs the block scan slower on a call of a hundred bars */
TA_RetCode donchian_ALT2(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   double lowest, highest, tmpLow, tmpHigh;
   int outIdx, nbInitialElementNeeded;
   int trailingIdx, lowestIdx, highestIdx, today, i;

   nbInitialElementNeeded = (optInTimePeriod-1);

   if( startIdx < nbInitialElementNeeded )
      startIdx = nbInitialElementNeeded;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   outIdx = 0;
   today       = startIdx;
   trailingIdx = startIdx-nbInitialElementNeeded;

   highestIdx  = -1;
   highest     = 0.0;
   lowestIdx   = -1;
   lowest      = 0.0;

   while( today <= endIdx )
   {
      tmpHigh = inHigh[today];
      tmpLow  = inLow[today];

      if( highestIdx < trailingIdx )
      {
         highestIdx = trailingIdx;
         highest = inHigh[highestIdx];
         i = highestIdx;
         TA_UNROLL(4)
         while( ++i<=today )
         {
            tmpHigh = inHigh[i];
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

      if( lowestIdx < trailingIdx )
      {
         lowestIdx = trailingIdx;
         lowest = inLow[lowestIdx];
         i = lowestIdx;
         TA_UNROLL(4)
         while( ++i<=today )
         {
            tmpLow = inLow[i];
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

      outRealUpperBand[outIdx]  = highest;
      outRealLowerBand[outIdx]  = lowest;
      outRealMiddleBand[outIdx] = (highest+lowest)/2.0;
      outIdx++;
      trailingIdx++;
      today++;
   }

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
