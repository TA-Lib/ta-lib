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
 *  122226 MF,CC  First version (issue #752).
 */

int usf_lookback(int optInTimePeriod)
{
   int structural;

   if( optInTimePeriod == 1 )
      return TA_UNSTABLE( TA_FUNC_UNST_USF, 0 );

   /* Ehlers' three-bar seed is state, never an output. */
   structural = optInTimePeriod - 1;
   if( structural < 3 )
      structural = 3;

   return structural
   + TA_UNSTABLE( TA_FUNC_UNST_USF, ta_auto_stabilization_ssf(K, optInTimePeriod) );
}

TA_RetCode usf(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int i, outIdx, today, lookbackTotal;
   double a1, s, x0, hp;

   /* hp1 and hp2 are declared between constants for the C stream
    * handle: side by side, gcc stores them as one vector, and the next bar's
    * loads wait for it.
    */
   double hp1, c2, hp2, c3, c1;
   double x1, x2;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = usf_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
      return TA_SUCCESS;

   /* No smoothing at period 1, as MA gives for every MAType. The formula itself
    * is not the identity there.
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

   /* The poles of SSF, with Ehlers' constants as he prints them: 1.414 and
    * 3.14159 in the radius, a full-precision pi in the angle. Keep the cosine
    * as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where a
    * last-bit libm difference in it moves the filter.
    */
   a1 = exp( -1.414 * 3.14159 / (double)optInTimePeriod );
   s  = sin( 1.414 * 3.14159265358979323846 / (2.0 * (double)optInTimePeriod) );
   c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
   c3 = -( a1 * a1 );
   c1 = ((1.0 + c2) - c3) / 4.0;

   /* The output is the price over the first three bars of the history, so the
    * high-pass starts at 0.
    */
   today = startIdx - lookbackTotal;
   x2  = inReal[today + 1];
   x1  = inReal[today + 2];
   hp1 = 0.0;
   hp2 = 0.0;
   today += 3;

   /* Skip the rest of the lookback: run the recurrence, publish nothing. */
   i = lookbackTotal - 3;
   while( i != 0 )
   {
      x0  = inReal[today];
      hp  = c2 * hp1 + (c3 * hp2 + c1 * ((x0 - 2.0 * x1) + x2));
      x2  = x1;
      x1  = x0;
      hp2 = hp1;
      hp1 = hp;
      today++;
      i--;
   }

   outIdx = 0;
   while( today <= endIdx )
   {
      /* The input minus its high-pass, not the closed form on the output: a
       * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
       * the newest value, so that keeps the bar rate at one fused step.
       */
      x0  = inReal[today];
      hp  = c2 * hp1 + (c3 * hp2 + c1 * ((x0 - 2.0 * x1) + x2));
      x2  = x1;
      x1  = x0;
      hp2 = hp1;
      hp1 = hp;

      outReal[outIdx] = x0 - hp;
      outIdx = outIdx + 1;
      today++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
