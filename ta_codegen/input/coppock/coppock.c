/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090526 KL     First version (issue #362).
 *  121226 MF,CC  TA_WMA's faster arithmetic (issue #692).
 */

int coppock_lookback(int optInWMAPeriod, int optInROC1Period, int optInROC2Period)
{
   /* The ROC sum needs max(p1,p2) prior bars before it exists at all, and the
    * WMA needs optInWMAPeriod values of that sum -> the first output sits at
    * max(p1,p2) + optInWMAPeriod - 1. The lookback keys off the MAX, which is
    * why optInROC1Period > optInROC2Period is accepted rather than rejected:
    * the formula is symmetric in the two ROCs (issue #362, decision 2).
    */
   if( optInROC1Period > optInROC2Period )
      return optInROC1Period + optInWMAPeriod - 1;
   return optInROC2Period + optInWMAPeriod - 1;
}

TA_RetCode coppock(int startIdx, int endIdx,
   const double inReal[],
   int optInWMAPeriod,
   int optInROC1Period,
   int optInROC2Period,
   int *outBegIdx,
   int *outNBElement,
   double outReal[])
{
   int outIdx, inIdx, lookbackTotal, runEndIdx, q, ringWalk, ringSize, runLength;
   int roc1Idx, roc2Idx;
   double periodSum, periodSub, tempReal, tempReal2, trailingValue, rw, newestWeight, divider;
   double base1, base2, roc1, roc2;
   CIRCBUF_PROLOG(sRing,double,50);

   /* Coppock Curve: a WMA(optInWMAPeriod) of the SUM of two rates of change,
    * ROC(optInROC1Period) + ROC(optInROC2Period). The sum, not the mean:
    * every published definition sums them; Tulip's beta/copp.c averages and
    * therefore reads at exactly half this amplitude. A clean 2.000000x ratio
    * against Tulip is Tulip's variant, not a defect here (issue #362).
    *
    * The smoothed series is the inline expression
    *    S(j) = R(j,p1) + R(j,p2)
    *    R(j,p) = (inReal[j-p] != 0.0) ? ((inReal[j]/inReal[j-p])-1.0)*100.0
    *                                  : 0.0
    * -- TA_ROC's own zero guard included, so a zero price yields 0.0 exactly
    * where TA_ROC yields 0.0, never an inf that pollutes the window. Each
    * lagged denominator goes through its own trailing cursor advanced in
    * lock-step (TA_ROC's own shape) -- a parameter-sized lag subscript is
    * outside the stream classifier's index grammar.
    *
    * The WMA stage reproduces TA_WMA's recurrence verbatim -- the triangle
    * divider computed in double (#142), one step per total and bar, and the
    * same re-anchor bars -- because anything short of verbatim breaks the
    * bit-exact composite differential against TA_ROC + TA_ROC + TA_WMA. S is
    * a DERIVED series that is never materialised, so, exactly as in TA_HMA's
    * outer stage, each S value is computed once and carried in a
    * (optInWMAPeriod-1)-slot ring: the trailing subtraction reads the
    * expiring slot and the re-anchor walks the ring, oldest first, weight
    * counting up from 1, then adds the current bar at weight w. Both steps stay
    * additions here: with TA_WMA's subtraction, same bits, Java on arm64 is 10%
    * slower.
    */

   lookbackTotal = coppock_lookback( optInWMAPeriod, optInROC1Period, optInROC2Period );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx    = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Triangle divider in double: the int product w*(w+1) overflows int32 at
    * w >= 46341 (#142), exactly as in TA_WMA.
    */
   newestWeight = (double)optInWMAPeriod;
   divider = (double)optInWMAPeriod*(optInWMAPeriod+1)/2.0;

   outIdx = 0;

   /* The S value computed at bar t expires optInWMAPeriod-1 bars later, so a
    * single-cursor ring of optInWMAPeriod-1 slots is enough: read the
    * expiring value, overwrite the slot, advance. At w == 1 the recurrence's
    * state is never consumed (see the identity output below), but the ring
    * still needs one slot for the reads to stay in bounds.
    */
   ringSize = optInWMAPeriod - 1;
   if( ringSize < 1 )
      ringSize = 1;
   CIRCBUF_INIT(sRing,double,ringSize);
   /* At w == 1 the warm-up below never runs, so the first ring read would see
    * an undefined slot; at w > 1 the warm-up overwrites every slot.
    */
   sRing[0] = 0.0;

   /* One trailing cursor per ROC denominator, advanced in lock-step from the
    * warm-up onward.
    */
   inIdx   = startIdx - (optInWMAPeriod-1);
   roc1Idx = inIdx - optInROC1Period;
   roc2Idx = inIdx - optInROC2Period;

   /* Warm-up: the w-1 S values before the first output fill the ring, which
    * the first bar's re-anchor then reads.
    */
   while( inIdx < startIdx )
   {
      base1 = inReal[roc1Idx];
      roc1Idx++;
      base2 = inReal[roc2Idx];
      roc2Idx++;
      roc1 = (base1 != 0.0) ? ((inReal[inIdx]/base1)-1.0)*100.0 : 0.0;
      roc2 = (base2 != 0.0) ? ((inReal[inIdx]/base2)-1.0)*100.0 : 0.0;
      tempReal = roc1 + roc2;
      sRing[sRing_Idx] = tempReal;
      CIRCBUF_NEXT(sRing);
      inIdx++;
   }

   /* Tight loop for the requested range. */
   while( inIdx <= endIdx )
   {
      base1 = inReal[roc1Idx];
      roc1Idx++;
      base2 = inReal[roc2Idx];
      roc2Idx++;
      roc1 = (base1 != 0.0) ? ((inReal[inIdx]/base1)-1.0)*100.0 : 0.0;
      roc2 = (base2 != 0.0) ? ((inReal[inIdx]/base2)-1.0)*100.0 : 0.0;
      tempReal = roc1 + roc2;

      /* Build both totals from the window on TA_WMA's bars: the first, then
       * every 6*w. The window lives in the ring (w-1 prior S values, sRing_Idx
       * the oldest) plus the current bar's tempReal at weight w.
       */
      periodSub = 0.0;
      periodSum = 0.0;
      rw = 1.0;
      ringWalk = sRing_Idx;
      for( q = 0; q < ringSize; q++ )
      {
         tempReal2 = sRing[ringWalk];
         periodSub += tempReal2;
         periodSum += tempReal2*rw;
         rw++;
         ringWalk++;
         if( ringWalk >= ringSize ) ringWalk = 0;
      }
      periodSub += tempReal;
      periodSum += tempReal*newestWeight;

      /* Read the expiring S value BEFORE overwriting its slot with the
       * current one -- the ring is the aliasing-safe stand-in for TA_WMA's
       * "save the trailing value before the store" rule.
       */
      trailingValue = sRing[sRing_Idx];
      sRing[sRing_Idx] = tempReal;
      CIRCBUF_NEXT(sRing);

      /* Keep the identity arm: at w == 1 ringSize clamps to 1, so the window
       * above holds one value too many.
       */
      if( optInWMAPeriod == 1 )
         outReal[outIdx] = tempReal;
      else
         outReal[outIdx] = periodSum/divider;
      outIdx++;
      inIdx++;

      runLength = 0;
      if( optInWMAPeriod > 1 )
         runLength = 6*optInWMAPeriod - 1;
      if( runLength > endIdx + 1 - inIdx )
         runLength = endIdx + 1 - inIdx;
      runEndIdx = inIdx + runLength;
      while( inIdx < runEndIdx )
      {
         base1 = inReal[roc1Idx];
         roc1Idx++;
         base2 = inReal[roc2Idx];
         roc2Idx++;
         roc1 = (base1 != 0.0) ? ((inReal[inIdx]/base1)-1.0)*100.0 : 0.0;
         roc2 = (base2 != 0.0) ? ((inReal[inIdx]/base2)-1.0)*100.0 : 0.0;
         inIdx++;
         tempReal = roc1 + roc2;
         periodSum += tempReal*newestWeight - periodSub;
         periodSub += tempReal - trailingValue;
         trailingValue = sRing[sRing_Idx];
         sRing[sRing_Idx] = tempReal;
         CIRCBUF_NEXT(sRing);
         outReal[outIdx++] = periodSum/divider;
      }
   }

   CIRCBUF_DESTROY(sRing);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} one bar at a time: the re-anchor is counted down per bar */
TA_RetCode coppock_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInWMAPeriod,
   int optInROC1Period,
   int optInROC2Period,
   int *outBegIdx,
   int *outNBElement,
   double outReal[])
{
   int outIdx, inIdx, lookbackTotal, q, ringWalk, ringSize;
   int barsUntilAnchor;
   int roc1Idx, roc2Idx;
   double periodSum, periodSub, tempReal, tempReal2, trailingValue, rw, divider;
   double base1, base2, roc1, roc2;
   CIRCBUF_PROLOG(sRing,double,50);

   lookbackTotal = coppock_lookback( optInWMAPeriod, optInROC1Period, optInROC2Period );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx    = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Triangle divider in double: the int product w*(w+1) overflows int32 at
    * w >= 46341 (#142), exactly as in TA_WMA.
    */
   divider = (double)optInWMAPeriod*(optInWMAPeriod+1)/2.0;

   outIdx = 0;

   /* The S value computed at bar t expires optInWMAPeriod-1 bars later, so a
    * single-cursor ring of optInWMAPeriod-1 slots is enough: read the
    * expiring value, overwrite the slot, advance. At w == 1 the recurrence's
    * state is never consumed (see the identity output below), but the ring
    * still needs one slot for the reads to stay in bounds.
    */
   ringSize = optInWMAPeriod - 1;
   if( ringSize < 1 )
      ringSize = 1;
   CIRCBUF_INIT(sRing,double,ringSize);
   /* At w == 1 the warm-up below never runs, so the first ring read would see
    * an undefined slot; at w > 1 the warm-up overwrites every slot.
    */
   sRing[0] = 0.0;

   /* One trailing cursor per ROC denominator, advanced in lock-step from the
    * warm-up onward.
    */
   inIdx   = startIdx - (optInWMAPeriod-1);
   roc1Idx = inIdx - optInROC1Period;
   roc2Idx = inIdx - optInROC2Period;

   /* Warm-up: the w-1 S values before the first output fill the ring, which
    * the first bar's re-anchor then reads.
    */
   while( inIdx < startIdx )
   {
      base1 = inReal[roc1Idx];
      roc1Idx++;
      base2 = inReal[roc2Idx];
      roc2Idx++;
      roc1 = (base1 != 0.0) ? ((inReal[inIdx]/base1)-1.0)*100.0 : 0.0;
      roc2 = (base2 != 0.0) ? ((inReal[inIdx]/base2)-1.0)*100.0 : 0.0;
      tempReal = roc1 + roc2;
      sRing[sRing_Idx] = tempReal;
      CIRCBUF_NEXT(sRing);
      inIdx++;
   }
   periodSum = periodSub = trailingValue = 0.0;
   barsUntilAnchor = 1;

   /* Tight loop for the requested range. */
   while( inIdx <= endIdx )
   {
      base1 = inReal[roc1Idx];
      roc1Idx++;
      base2 = inReal[roc2Idx];
      roc2Idx++;
      roc1 = (base1 != 0.0) ? ((inReal[inIdx]/base1)-1.0)*100.0 : 0.0;
      roc2 = (base2 != 0.0) ? ((inReal[inIdx]/base2)-1.0)*100.0 : 0.0;
      tempReal = roc1 + roc2;

      /* Re-anchor on TA_WMA's bars: the first, then every 6*w. The window
       * lives in the ring (w-1 prior S values, sRing_Idx the oldest) plus the
       * current bar's tempReal at weight w.
       */
      barsUntilAnchor--;
      if( TA_UNLIKELY(barsUntilAnchor <= 0) )
      {
         barsUntilAnchor = 6 * optInWMAPeriod;
         periodSub = 0.0;
         periodSum = 0.0;
         rw = 1.0;
         ringWalk = sRing_Idx;
         for( q = 0; q < ringSize; q++ )
         {
            tempReal2 = sRing[ringWalk];
            periodSub += tempReal2;
            periodSum += tempReal2*rw;
            rw++;
            ringWalk++;
            if( ringWalk >= ringSize ) ringWalk = 0;
         }
         periodSub += tempReal;
         periodSum += tempReal*optInWMAPeriod;
      }
      else
      {
         periodSum += tempReal*optInWMAPeriod - periodSub;
         periodSub += tempReal - trailingValue;
      }

      /* Read the expiring S value BEFORE overwriting its slot with the
       * current one -- the ring is the aliasing-safe stand-in for TA_WMA's
       * "save the trailing value before the store" rule.
       */
      trailingValue = sRing[sRing_Idx];
      sRing[sRing_Idx] = tempReal;
      CIRCBUF_NEXT(sRing);

      /* Keep the identity arm, as in the batch body. */
      if( optInWMAPeriod == 1 )
         outReal[outIdx] = tempReal;
      else
         outReal[outIdx] = periodSum/divider;
      outIdx++;
      inIdx++;
   }

   CIRCBUF_DESTROY(sRing);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
