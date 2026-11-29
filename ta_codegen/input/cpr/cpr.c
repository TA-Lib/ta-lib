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
 *  112826 MF,CC  First version (#626).
 */

int cpr_lookback(void)
{
   return 1;
}

TA_RetCode cpr(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   int i, outIdx;
   double h, l, c, p, bc, tc;

   if( startIdx < 1 )
      startIdx = 1;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   outIdx = 0;
   for( i = startIdx; i <= endIdx; i++ )
   {
      /* Read all three inputs before any store: an output may alias an input,
       * and at startIdx 1 the slot written is the slot read.
       */
      h = inHigh[i-1];
      l = inLow[i-1];
      c = inClose[i-1];

      p = ( h + l + c ) / 3.0;
      bc = ( h + l ) / 2.0;
      tc = ( p - bc ) + p;

      outRealMiddleBand[outIdx] = p;
      if( tc < bc )
      {
         outRealUpperBand[outIdx] = bc;
         outRealLowerBand[outIdx] = tc;
      }
      else
      {
         outRealUpperBand[outIdx] = tc;
         outRealLowerBand[outIdx] = bc;
      }
      outIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
