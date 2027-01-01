/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  BT       Barry Tsung
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY      Description
 *  -------------------------------------------------------------------
 *  112605 MF      Initial version.
 *  021806 MF,BT   Fix #1434450 reported by BT.
 *  082326 MF,CC   Fix #253. Test the gain+loss total exactly instead of against
 *                 the fixed TA_IS_ZERO band, which zeroed the oscillator for any
 *                 instrument quoted small enough to fall under it.
 *  091326 MF,CC   #411 Wilder step without a divide or a branch.
 *  092826 MF,CC   #466 Drop the period-1 copy-through; the range starts at 2.
 *  120226 MF,CC   0 once the smoothed total decays below the smallest normal
 *                 double (#633).
 *  123026 MF,CC Plain Wilder sums, decayed in two steps: the 1/period cancels.
 */

int cmo_lookback(int optInTimePeriod)
{
   return optInTimePeriod
   + TA_UNSTABLE( TA_FUNC_UNST_CMO, ta_auto_stabilization_wilder_ratio(K, optInTimePeriod) );
}

TA_RetCode cmo(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int outIdx;

   int today, lookbackTotal, i;
   double gainDelta;
   double prevGain, prevLoss, kept, prevValue;
   double price, tempValue1, tempValue2;
   double heldGain, heldLoss;

   *outBegIdx = 0;
   *outNBElement = 0;

   /* Adjust startIdx to account for the lookback period. */
   lookbackTotal = cmo_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   outIdx = 0; /* Index into the output. */

   kept = (double)(optInTimePeriod-1) / (double)optInTimePeriod;

   /* Accumulate the gains and the losses of the initial period.
    */
   today = startIdx-lookbackTotal;
   prevValue = inReal[today];

   prevGain = 0.0;
   prevLoss = 0.0;
   today++;
   for( i=optInTimePeriod; i > 0; i-- )
   {
      price = inReal[today++];
      tempValue2 = price - prevValue;
      prevValue  = price;
      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
   }

   /* Subsequent prevLoss and prevGain are smoothed
    * using the previous values (Wilder's approach):
    *    prev = prev * (period-1)/period + today
    * Both sums stay without his 1/period, which cancels in the ratio.
    * gainDelta - tempValue2 is the exact loss delta for every finite
    * tempValue2, so both accumulators step without a branch.
    */

   /* Often documentation present the RSI calculation as follow:
    *    RSI = 100 - (100 / 1 + (prevGain/prevLoss))
    *
    * The following is equivalent:
    *    RSI = 100 * (prevGain/(prevGain+prevLoss))
    *
    * The second equation is used here for speed optimization.
    *
    * prevGain+prevLoss is tested against the smallest normal double, never a
    * fixed band: a gain carries the quote unit, so a constant put against it
    * zeroes a healthy oscillator for an instrument quoted below it (issue
    * #253). Not against 0 either: in a flat run both only decay, and on their
    * subnormal floor the quotient is rounding noise.
    */
   if( today > startIdx )
   {
      tempValue1 = prevGain+prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 )
         outReal[outIdx++] = 100.0*((prevGain-prevLoss)/tempValue1);
      else
         outReal[outIdx++] = 0.0;
   }
   else
   {
      /* Skip the unstable period. Do the processing
       * but do not write it in the output.
       */
      while( today < startIdx )
      {
         price = inReal[today];
         tempValue2 = price - prevValue;
         prevValue  = price;

         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         heldLoss = prevLoss * kept;
         heldGain = prevGain * kept;
         prevGain = heldGain + gainDelta;
         prevLoss = heldLoss + (gainDelta - tempValue2);

         today++;
      }
   }

   /* Unstable period skipped... now continue
    * processing if needed.
    */
   while( today <= endIdx )
   {
      price = inReal[today++];
      tempValue2 = price - prevValue;
      prevValue  = price;

      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      heldLoss = prevLoss * kept;
      heldGain = prevGain * kept;
      prevGain = heldGain + gainDelta;
      prevLoss = heldLoss + (gainDelta - tempValue2);
      tempValue1 = prevGain+prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 )
         outReal[outIdx++] = 100.0*((prevGain-prevLoss)/tempValue1);
      else
         outReal[outIdx++] = 0.0;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
