/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JK       John Kingola
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120526 JK     Initial Version (#666).
 *  120626 MF,CC  Speed optimization: batch in amortized constant time
 *                per bar, one division per peak run (#666).
 */

int maxdd_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode maxdd(int startIdx, int endIdx,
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

   /* Each window is scanned afresh, oldest bar first, so a value does not
    * depend on startIdx. For a fixed positive peak the rounded drawdown
    * only grows as the value falls, so the lowest value of each peak's run
    * gives the run's largest drawdown, bit for bit. A peak <= 0 gives no
    * drawdown above the 0 every window starts from.
    */
   while( today <= endIdx )
   {
      double peak, trough, value, drawdown, maxDrawdown;
      int i;

      peak = 0.0;
      trough = 0.0;
      maxDrawdown = 0.0;
      for( i = optInTimePeriod; i-- != 0; )
      {
         value = inReal[today-i];
         if( i == optInTimePeriod-1 || value > peak )
         {
            if( peak > 0.0 )
            {
               drawdown = (peak-trough)/peak;
               if( drawdown > maxDrawdown )
                  maxDrawdown = drawdown;
            }
            peak = value;
            trough = value;
         }
         else if( value < trough )
            trough = value;
      }
      if( peak > 0.0 )
      {
         drawdown = (peak-trough)/peak;
         if( drawdown > maxDrawdown )
            maxDrawdown = drawdown;
      }
      outReal[outIdx++] = 100.0*maxDrawdown;
      today++;
   }

   *outNBElement = outIdx;
   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} */
TA_RetCode maxdd_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   CIRCBUF_PROLOG(win,double,30);
   CIRCBUF_PROLOG(sufDrawdown,double,30);
   CIRCBUF_PROLOG(sufPeak,double,30);
   CIRCBUF_PROLOG(recPeak,double,30);
   CIRCBUF_PROLOG(recLow,double,30);
   CIRCBUF_PROLOG(recDrawdown,double,30);
   int lookback, today, outIdx, i, k, blockStart, haveFront, frontLeft;
   int nRec, nLow, sp;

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

   /* Below this period the rescan of the base is faster. */
   if( optInTimePeriod < 10 )
   {
      while( today <= endIdx )
      {
         double peak, value, drawdown, maxDrawdown;

         peak = 0.0;
         maxDrawdown = 0.0;
         for( i = optInTimePeriod; i-- != 0; )
         {
            value = inReal[today-i];
            if( i == optInTimePeriod-1 || value > peak )
               peak = value;
            else if( peak != 0.0 )
            {
               drawdown = (peak-value)/peak;
               if( drawdown > maxDrawdown )
                  maxDrawdown = drawdown;
            }
         }
         outReal[outIdx++] = 100.0*maxDrawdown;
         today++;
      }
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   /* A window is a suffix of the previous block of optInTimePeriod bars and
    * a prefix of the current one. Every term combined below is a drawdown
    * the rescan computes from the same two doubles, so the bits match. Every
    * input read precedes the writes that could reach it and the previous
    * block is read from a copy, so outReal may alias inReal.
    */
   CIRCBUF_INIT( win, double, optInTimePeriod );
   CIRCBUF_INIT( sufDrawdown, double, optInTimePeriod );
   CIRCBUF_INIT( sufPeak, double, optInTimePeriod );
   CIRCBUF_INIT( recPeak, double, optInTimePeriod );
   CIRCBUF_INIT( recLow, double, optInTimePeriod );
   CIRCBUF_INIT( recDrawdown, double, optInTimePeriod );

   blockStart = startIdx - lookback;
   haveFront = 0;
   while( blockStart <= endIdx )
   {
      double peak, trough, value, drawdown, maxDrawdown, frontPeak, lowBefore;
      double backLow, allDrawdown, newDrawdown;

      frontPeak = 0.0;
      if( haveFront != 0 )
      {
         /* The peaks seen from bar i on, each with its run's lowest value
          * and the largest drawdown of it and every later peak.
          */
         sp = 0;
         peak = win[lookback];
         for( i = lookback; i >= 0; i-- )
         {
            value = win[i];
            trough = value;
            while( sp > 0 && recPeak[sp-1] <= value )
            {
               if( recLow[sp-1] < trough )
                  trough = recLow[sp-1];
               sp--;
            }
            drawdown = 0.0;
            if( value > 0.0 )
               drawdown = (value-trough)/value;
            if( sp > 0 && recDrawdown[sp-1] > drawdown )
               drawdown = recDrawdown[sp-1];
            recPeak[sp] = value;
            recLow[sp] = trough;
            recDrawdown[sp] = drawdown;
            sp++;
            sufDrawdown[i] = drawdown;
            if( value > peak )
               peak = value;
            sufPeak[i] = peak;
         }
      }

      /* frontPeak only falls as the window moves and the back's peaks only
       * rise, so nLow, the count of back peaks <= frontPeak, moves one way.
       */
      nRec = 0;
      nLow = 0;
      trough = 0.0;
      backLow = 0.0;
      allDrawdown = 0.0;
      newDrawdown = 0.0;
      k = 0;
      while( k < optInTimePeriod && blockStart+k <= endIdx )
      {
         value = inReal[blockStart+k];
         win[k] = value;
         frontLeft = 0;
         if( haveFront != 0 && k != lookback )
         {
            frontLeft = 1;
            frontPeak = sufPeak[k+1];
            while( nLow > 0 && recPeak[nLow-1] > frontPeak )
            {
               nLow--;
               if( nLow < nRec-1 && recDrawdown[nLow] > newDrawdown )
                  newDrawdown = recDrawdown[nLow];
            }
         }
         if( nRec == 0 || value > recPeak[nRec-1] )
         {
            if( nRec > 0 )
            {
               peak = recPeak[nRec-1];
               drawdown = 0.0;
               if( peak > 0.0 )
                  drawdown = (peak-trough)/peak;
               recDrawdown[nRec-1] = drawdown;
               if( drawdown > allDrawdown )
                  allDrawdown = drawdown;
               if( nRec-1 >= nLow && drawdown > newDrawdown )
                  newDrawdown = drawdown;
            }
            recPeak[nRec] = value;
            recLow[nRec] = backLow;
            nRec++;
            trough = value;
            if( frontLeft != 0 && value <= frontPeak )
               nLow++;
         }
         else if( value < trough )
            trough = value;
         if( k == 0 || value < backLow )
            backLow = value;

         if( blockStart+k >= startIdx )
         {
            peak = recPeak[nRec-1];
            drawdown = 0.0;
            if( peak > 0.0 )
               drawdown = (peak-trough)/peak;
            if( frontLeft == 0 )
            {
               maxDrawdown = allDrawdown;
               if( drawdown > maxDrawdown )
                  maxDrawdown = drawdown;
            }
            else
            {
               maxDrawdown = sufDrawdown[k+1];
               if( nLow > 0 && frontPeak > 0.0 )
               {
                  lowBefore = backLow;
                  if( nLow < nRec )
                     lowBefore = recLow[nLow];
                  value = (frontPeak-lowBefore)/frontPeak;
                  if( value > maxDrawdown )
                     maxDrawdown = value;
               }
               if( newDrawdown > maxDrawdown )
                  maxDrawdown = newDrawdown;
               if( nLow < nRec && drawdown > maxDrawdown )
                  maxDrawdown = drawdown;
            }
            outReal[outIdx++] = 100.0*maxDrawdown;
         }
         k++;
      }
      haveFront = 1;
      blockStart = blockStart + optInTimePeriod;
   }

   CIRCBUF_DESTROY(win);
   CIRCBUF_DESTROY(sufDrawdown);
   CIRCBUF_DESTROY(sufPeak);
   CIRCBUF_DESTROY(recPeak);
   CIRCBUF_DESTROY(recLow);
   CIRCBUF_DESTROY(recDrawdown);

   *outNBElement = outIdx;
   return TA_SUCCESS;
}
