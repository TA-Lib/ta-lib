/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JK       John Kingola
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120526 JK     Initial Version (#666).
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
    * depend on startIdx.
    */
   while( today <= endIdx )
   {
      double peak, value, drawdown, maxDrawdown;
      int i;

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
