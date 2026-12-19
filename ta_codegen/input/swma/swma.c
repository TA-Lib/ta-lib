/* Symmetrically Weighted Moving Average: the four-bar smoother with
 * weights 1, 2, 2, 1 that John F. Ehlers uses ahead of his oscillators
 * ("RSI Smoothing", MESA Software, 2001; "Relative Vigor Index",
 * Technical Analysis of Stocks & Commodities, January 2002).
 *
 * List of contributors:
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
 *  121926 MF,CC  First version (issue #740).
 */

int swma_lookback(void)
{
   return 3;
}

TA_RetCode swma(int startIdx, int endIdx,
   const double inReal[],
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int inIdx, outIdx;
   double anchor;

   if( startIdx < 3 )
      startIdx = 3;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Summing the differences from one bar of the window, rather than
    * the four weighted bars, returns a flat window exactly. Keep that form.
    */
   outIdx = 0;
   inIdx  = startIdx;
   while( inIdx <= endIdx )
   {
      anchor = inReal[inIdx-1];
      outReal[outIdx++] = anchor + ( (inReal[inIdx-3]-anchor) + (inReal[inIdx]-anchor) + 2.0*(inReal[inIdx-2]-anchor) ) / 6.0;
      inIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
