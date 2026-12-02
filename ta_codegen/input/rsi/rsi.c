/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  112400 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  062804 MF    Resolve div by zero bug on limit case.
 *  082326 MF,CC Fix #253. Test the gain+loss total exactly instead of against
 *               the fixed TA_IS_ZERO band, which zeroed the index for any
 *               instrument quoted small enough to fall under it.
 *  090926 MF,CC #410 Scale the Wilder step by a hoisted 1/period and split the
 *               gain/loss without a branch; the loop-carried chain keeps
 *               neither a divide nor a 50/50 mispredict.
 *  092826 MF,CC #466 Drop the period-1 copy-through; the range starts at 2.
 *  093026 MF,CC #480 Answer the neutral 50 instead of 0 when neither a gain nor
 *               a loss has been seen; 0 read as extremely oversold.
 *  111726 MF,CC #573 Compute the gain select ahead of the stores to prevValue and
 *               the carried sums.
 *  120226 MF,CC 50 once the smoothed total decays below the smallest normal
 *               double (#633).
 */

int rsi_lookback(int optInTimePeriod)
{
   return optInTimePeriod
   + TA_UNSTABLE( TA_FUNC_UNST_RSI, ta_auto_stabilization_wilder_ratio(K, optInTimePeriod) );
}

TA_RetCode rsi(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   size_t outIdx;
   size_t today;
   size_t lookbackTotal;
   int i;
   double gainDelta;
   double invPeriod;
   double prevGain;
   double prevLoss;
   double prevValue;
   double tempValue1;
   double tempValue2;

   /* The following algorithm is base on the original
    * work from Wilder's and shall represent the
    * original idea behind the classic RSI.
    */

   *outBegIdx = 0;
   *outNBElement = 0;

   /* Adjust startIdx to account for the lookback period. */
   lookbackTotal = (int)(rsi_lookback( optInTimePeriod ));

   if( startIdx < lookbackTotal )
   {
      startIdx = lookbackTotal;
   }

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      return TA_SUCCESS;
   }

   outIdx = 0; /* Index into the output. */

   invPeriod = 1.0 / (double)optInTimePeriod;

   /* Accumulate Wilder's "Average Gain" and "Average Loss"
    * among the initial period.
    */
   today = startIdx-lookbackTotal;
   prevValue = (double)(inReal[today]);

   prevGain = 0.0;
   prevLoss = 0.0;
   today = today + 1;
   for( i = optInTimePeriod; i > 0; i-- ) {
      tempValue1 = (double)(inReal[today]); today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      prevValue  = tempValue1;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
   }

   /* Subsequent prevLoss and prevGain are smoothed
    * using the previous values (Wilder's approach).
    *  1) Multiply the previous by 'period-1'.
    *  2) Add today's gain to one accumulator and today's loss to the other,
    *     both unconditionally: gainDelta - tempValue2 is the exact loss delta
    *     for every finite tempValue2, so no branch on a 50/50 predicate.
    *  3) Scale by 1/'period'.
    * Keep the gain select ahead of every store to the carried state: a stream
    * step that reads a sum back after the select pays a store-to-load round
    * trip per bar.
    */
   prevLoss *= invPeriod;
   prevGain *= invPeriod;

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
    *
    * A zero total is 0/0, no gain against no loss, so it answers the neutral
    * 50 (issue #480). Keep it apart from the one-sided cases, which are 0 and
    * 100 and reach the division.
    */
   if( today > startIdx )
   {
      tempValue1 = prevGain+prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 )
      {
         outReal[outIdx] = 100.0*(prevGain/tempValue1); outIdx = outIdx + 1;
      }
      else
      {
         outReal[outIdx] = 50.0; outIdx = outIdx + 1;
      }
   }
   else
   {
      /* Skip the unstable period. Do the processing
       * but do not write it in the output.
       */
      while( today < startIdx )
      {
         tempValue1 = (double)(inReal[today]);
         tempValue2 = tempValue1 - prevValue;
         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         prevValue  = tempValue1;

         prevLoss *= (double)(optInTimePeriod-1);
         prevGain *= (double)(optInTimePeriod-1);
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;

         prevLoss *= invPeriod;
         prevGain *= invPeriod;

         today = today + 1;
      }
   }

   /* Unstable period skipped... now continue
    * processing if needed.
    */
   while( today <= endIdx )
   {
      tempValue1 = (double)(inReal[today]); today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      prevValue  = tempValue1;

      prevLoss *= (double)(optInTimePeriod-1);
      prevGain *= (double)(optInTimePeriod-1);
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;

      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      tempValue1 = prevGain+prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 )
      {
         outReal[outIdx] = 100.0*(prevGain/tempValue1); outIdx = outIdx + 1;
      }
      else
      {
         outReal[outIdx] = 50.0; outIdx = outIdx + 1;
      }
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
