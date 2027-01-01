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
 *  123126 MF,CC  Creation (synthetic gate: two averages a vector apart,
 *                and selects between equal values).
 *
 * SYNTHETIC GATE FUNCTION - never shipped; see input_synth/README.md.
 * What this fixture covers, and what would silently reduce that coverage,
 * is in synth30.md: one copy, so there is one thing to keep true.
 */

int synth30_lookback(int optInFastPeriod, int optInSlowPeriod)
{
   return 1;
}

TA_RetCode synth30(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int *outBegIdx, int *outNBElement,
   double outUpper[],
   double outLower[],
   double outGap[])
{
   int today, outIdx;
   double fast, slow, highZero, lowZero, upper, lower, gap;

   if( startIdx < 1 )
      startIdx = 1;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   fast = inHigh[startIdx-1];
   slow = inLow[startIdx-1];
   today = startIdx;
   outIdx = 0;
   while( today <= endIdx )
   {
      fast = (fast + inHigh[today]) / (double)optInFastPeriod;
      slow = (slow + inLow[today]) / (double)optInSlowPeriod;

      highZero = (inHigh[today] - inHigh[today-1]) * 0.0;
      lowZero = (inLow[today] - inLow[today-1]) * 0.0;

      upper = highZero;
      if( upper < lowZero )
         upper = lowZero;
      lower = highZero;
      if( lowZero < lower )
         lower = lowZero;

      gap = slow - fast;
      if( highZero <= lowZero )
         gap = fast - slow;

      outUpper[outIdx] = upper;
      outLower[outIdx] = lower;
      outGap[outIdx] = gap;
      outIdx++;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
