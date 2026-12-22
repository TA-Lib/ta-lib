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
 *  122226 MF,CC  First version (issue #750).
 */

int roofing_lookback(int optInLPPeriod, int optInHPPeriod)
{
   int structural;

   /* SSF's lookback for the last stage. The seed bar's 0 is never an output.
    *
    * Auto: the high-pass has a double pole at 1 - alpha1 and the SuperSmoother a
    * complex pair at radius exp(-1.414*3.14159/LP); either one's e-fold costs at
    * most its own period over 4.4422 bars, taken as 5/22 of it. The slower stage
    * sets the per-level part. The four slots start apart, so the difference of
    * two starts is any mix of the four modes: against the largest it ever shows,
    * the worst mix costs 5 more e-folds of the longer period and 2 of the
    * shorter, sized at K = 37 (rules_check.py).
    */
   structural = optInLPPeriod - 1;
   if( structural < 3 )
      structural = 3;

   if( optInLPPeriod > optInHPPeriod )
      return structural
   + TA_UNSTABLE( TA_FUNC_UNST_ROOFING, (5 * ((K + 5) * optInLPPeriod + 2 * optInHPPeriod) + 21) / 22 );
   return structural
   + TA_UNSTABLE( TA_FUNC_UNST_ROOFING, (5 * ((K + 5) * optInHPPeriod + 2 * optInLPPeriod) + 21) / 22 );
}

TA_RetCode roofing(int startIdx, int endIdx,
   const double inReal[],
   int optInLPPeriod,
   int optInHPPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int i, outIdx, today, lookbackTotal;
   double h, sh, ch, alpha1, om, radius, s, c0;
   double x0, x1, x2, hp, y;

   /* hp1, hp2, y1 and y2 are declared between constants for the C stream
    * handle: side by side, gcc stores them as one vector, and the next bar's
    * loads wait for it.
    */
   double hp1, a1, y1, c2, hp2, a2, y2, c3, c1h;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = roofing_lookback( optInLPPeriod, optInHPPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
      return TA_SUCCESS;

   /* Ehlers' high-pass alpha, (cos t + sin t - 1) / cos t at t = .707*360/HP
    * degrees, so a full-precision pi in the angle.
    *
    * Keep it in the half angle h = t/2: cos t + sin t - 1 cancels more digits
    * the longer the period, and the cutoff drifts with them.
    */
   h      = 0.707 * 3.14159265358979323846 / (double)optInHPPeriod;
   sh     = sin(h);
   ch     = cos(h);
   alpha1 = (2.0 * sh * (ch - sh)) / (1.0 - 2.0 * sh * sh);

   om = 1.0 - alpha1;
   c0 = (1.0 - alpha1 / 2.0) * (1.0 - alpha1 / 2.0);
   a1 = 2.0 * om;
   a2 = -( om * om );

   /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
    * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
    * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
    * a last-bit libm difference in it moves the filter.
    */
   radius = exp( -1.414 * 3.14159 / (double)optInLPPeriod );
   s   = sin( 1.414 * 3.14159265358979323846 / (2.0 * (double)optInLPPeriod) );
   c2  = 2.0 * radius * (1.0 - 2.0 * s * s);
   c3  = -( radius * radius );
   c1h = 0.5 * ((1.0 - c2) - c3);

   /* Start in the steady state of a constant input equal to the first bar: the
    * high-pass answers 0 for a constant, so both stages start at 0.
    */
   today = startIdx - lookbackTotal;
   x1  = inReal[today];
   x2  = x1;
   hp1 = 0.0;
   hp2 = 0.0;
   y1  = 0.0;
   y2  = 0.0;

   /* Skip the lookback: run the recurrence, publish nothing. */
   i = lookbackTotal;
   while( i != 0 )
   {
      x0  = inReal[today];
      hp  = a1 * hp1 + (a2 * hp2 + c0 * ((x0 - 2.0 * x1) + x2));
      y   = c2 * y1 + (c3 * y2 + c1h * (hp + hp1));
      x2  = x1;
      x1  = x0;
      hp2 = hp1;
      hp1 = hp;
      y2  = y1;
      y1  = y;
      today++;
      i--;
   }

   outIdx = 0;
   while( today <= endIdx )
   {
      /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
       * its stage, so that keeps the bar rate at one fused step.
       */
      x0  = inReal[today];
      hp  = a1 * hp1 + (a2 * hp2 + c0 * ((x0 - 2.0 * x1) + x2));
      y   = c2 * y1 + (c3 * y2 + c1h * (hp + hp1));
      x2  = x1;
      x1  = x0;
      hp2 = hp1;
      hp1 = hp;
      y2  = y1;
      y1  = y;

      outReal[outIdx] = y;
      outIdx = outIdx + 1;
      today++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
