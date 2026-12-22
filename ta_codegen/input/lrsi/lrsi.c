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
 *  122226 MF,CC  First version (issue #749).
 */

int lrsi_lookback(double optInGamma)
{
   int count4, count8;

   /* No memory beyond the three bars of the structural lookback. */
   if( optInGamma == 0.0 )
      return 3 + TA_UNSTABLE( TA_FUNC_UNST_LRSI, 0 );

   /* The four taps share the pole gamma, 1/-ln(gamma) bars per e-fold, taken as
    * (1+gamma)/(2*(1-gamma)), which is never less. Stepped together they leave
    * gamma^age times a cubic of the age; 13 e-folds cover the worst cubic up to
    * K = 37 (rules_check.py). It bounds the taps, not their ratio.
    */
   count4 = (int)ceil( (23.0 * (1.0 + optInGamma)) / (2.0 * (1.0 - optInGamma)) );
   count8 = (int)ceil( (32.0 * (1.0 + optInGamma)) / (2.0 * (1.0 - optInGamma)) );

   /* 3: at gamma 0 the taps are the last four inputs. */
   return 3 + TA_UNSTABLE( TA_FUNC_UNST_LRSI, X == 4 ? count4 : count8 );
}

TA_RetCode lrsi(int startIdx, int endIdx,
   const double inReal[],
   double optInGamma,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int i, outIdx, today, lookbackTotal;
   double x0, l0, l1, l2, l3;

   /* prevL0, prevL1 and prevL2 are declared between constants for the C stream
    * handle: side by side, gcc stores them as one vector, and the next bar's
    * loads wait for it.
    */
   double prevL0, pole, prevL1, oneMinusPole, prevL2, prevL3;
   double d0, d1, d2, net, total;

   *outBegIdx = 0;
   *outNBElement = 0;

   lookbackTotal = lrsi_lookback( optInGamma );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
      return TA_SUCCESS;

   /* A local, not optInGamma, in the loops: its products are what fuses. */
   pole         = optInGamma;
   oneMinusPole = 1.0 - pole;

   /* Seed: the steady state of a constant input equal to the first bar. */
   today = startIdx - lookbackTotal;
   prevL0 = inReal[today];
   prevL1 = prevL0;
   prevL2 = prevL0;
   prevL3 = prevL0;
   today++;

   i = lookbackTotal - 1;
   while( i != 0 )
   {
      x0 = inReal[today];
      l0 = pole * (prevL0 - x0) + x0;
      l1 = pole * (prevL1 - l0) + prevL0;
      l2 = pole * (prevL2 - l1) + prevL1;
      l3 = pole * (prevL3 - l2) + prevL2;
      prevL0 = l0;
      prevL1 = l1;
      prevL2 = l2;
      prevL3 = l3;
      today++;
      i--;
   }

   outIdx = 0;
   while( today <= endIdx )
   {
      /* Each tap in two operations: g*(own previous - l) + previous of the tap
       * before is the formula's three terms, and exact on a constant input.
       */
      x0 = inReal[today];
      l0 = pole * (prevL0 - x0) + x0;
      l1 = pole * (prevL1 - l0) + prevL0;
      l2 = pole * (prevL2 - l1) + prevL1;
      l3 = pole * (prevL3 - l2) + prevL2;
      prevL0 = l0;
      prevL1 = l1;
      prevL2 = l2;
      prevL3 = l3;

      /* CU/(CU + CD) without a branch: total = CU + CD and net = CU - CD.
       * Keep both sums in the same order: |net| <= total then holds after
       * rounding too, so the output stays in [0, 1] and is exactly 0 or 1 when
       * the three differences share a sign.
       */
      d0 = l0 - l1;
      d1 = l1 - l2;
      d2 = l2 - l3;
      net   = (d0 + d1) + d2;
      total = (fabs(d0) + fabs(d1)) + fabs(d2);

      /* On a flat input the taps come to rest up to about 1/(1 - gamma) rounding
       * errors apart, so the band has to widen by that factor.
       */
      if( !TA_IS_ZERO_SCALED( total * oneMinusPole, fabs(l0) + fabs(l3) ) )
         outReal[outIdx] = 0.5 * (net / total + 1.0);
      else
         outReal[outIdx] = 0.5;
      outIdx = outIdx + 1;
      today++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
