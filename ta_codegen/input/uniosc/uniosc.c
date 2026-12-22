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
 *  122226 MF,CC  First version (issue #751).
 */

int uniosc_lookback(int optInTimePeriod)
{
   int structural;

   /* SSF's count for the smoother, plus the two bars of the difference. The
    * first step from the zero state is its own peak, a reading of 1 or -1
    * whatever its size, and is withheld.
    *
    * Auto: a measurement, not a bound. The smoother forgets its start at SSF's
    * 7P/31 bars an e-fold. The peaks of two starts then differ until a bar sets
    * a new one above both, and until that they decay together: 150 bars is what
    * 0.991 takes to bring a peak 3.9 times too high back down. A quiet stretch
    * after a larger move outlasts any count.
    */
   structural = optInTimePeriod - 1;
   if( structural < 3 )
      structural = 3;

   return structural + 2
   + TA_UNSTABLE( TA_FUNC_UNST_UNIOSC, (7 * (K + 5) * optInTimePeriod + 30) / 31 + 150 );
}

TA_RetCode uniosc(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int i, outIdx, today, lookbackTotal;
   double a1, s, x0, diff, y, absY;

   /* y1, y2, diff1 and peak are declared between constants for the C stream
    * handle: side by side, gcc stores them as one vector, and the next bar's
    * loads wait for it.
    */
   double y1, c2, y2, c3, diff1, c1q, peak;
   double x1, x2;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = uniosc_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
      return TA_SUCCESS;

   /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
    * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
    * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
    * a last-bit libm difference in it moves the filter.
    */
   a1 = exp( -1.414 * 3.14159 / (double)optInTimePeriod );
   s  = sin( 1.414 * 3.14159265358979323846 / (2.0 * (double)optInTimePeriod) );
   c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
   c3 = -( a1 * a1 );

   /* A quarter of c1: half for the average of two bars, half for Ehlers'
    * (x[0] - x[2])/2, so diff below is the plain difference. Both are exact.
    */
   c1q = 0.25 * ((1.0 - c2) - c3);

   /* Zero state, the steady state of a flat price. */
   today = startIdx - lookbackTotal;
   x2    = inReal[today + 1];
   x1    = inReal[today + 2];
   diff1 = x1 - inReal[today];
   y1    = 0.0;
   y2    = 0.0;
   peak  = 0.0;
   today += 3;

   /* Skip the rest of the lookback: run the recurrence, publish nothing. */
   i = lookbackTotal - 3;
   while( i != 0 )
   {
      x0    = inReal[today];
      diff  = x0 - x2;
      y     = c2 * y1 + (c3 * y2 + c1q * (diff + diff1));
      x2    = x1;
      x1    = x0;
      diff1 = diff;
      y2    = y1;
      y1    = y;

      peak  = 0.991 * peak;
      absY  = fabs(y);
      if( absY > peak )
         peak = absY;
      today++;
      i--;
   }

   outIdx = 0;
   while( today <= endIdx )
   {
      /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
       * the bar rate at one fused step.
       */
      x0    = inReal[today];
      diff  = x0 - x2;
      y     = c2 * y1 + (c3 * y2 + c1q * (diff + diff1));
      x2    = x1;
      x1    = x0;
      diff1 = diff;
      y2    = y1;
      y1    = y;

      peak  = 0.991 * peak;
      absY  = fabs(y);
      if( absY > peak )
         peak = absY;

      /* The smallest normal double: on a long flat run the peak decays to a
       * subnormal that never reaches 0, and the ratio would freeze there.
       */
      if( peak >= 2.2250738585072014e-308 )
         outReal[outIdx] = y / peak;
      else
         outReal[outIdx] = 0.0;
      outIdx = outIdx + 1;
      today++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
