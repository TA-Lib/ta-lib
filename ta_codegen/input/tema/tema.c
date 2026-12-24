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
 *  112400 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070226 MF,CC  Allow period of 1: output is an exact copy of the
 *                input, consistent with TA_MA (issues #48, #59). The
 *                natural math (3*e1 - 3*e2 + e3 with e1=e2=e3=x) is
 *                exact on x86 but not under FMA contraction (ARM64
 *                clang leaves ~1e-14 residue), so the copy is explicit.
 *  070526 MF,CC  Speed optimization: compute the three EMA in a single
 *                lockstep pass (bit-exact, no temporary buffers).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC  Fix #690. Faster: the averages carried unscaled.
 */

int tema_lookback(int optInTimePeriod)
{
   int retValue;

   /* Get lookack for one EMA. */
   retValue = ema_lookback( optInTimePeriod );

   return retValue * 3;
}

TA_RetCode tema(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevEMA1, prevEMA2, prevEMA3, tempReal, optInK_1;
   double emaBeta, weight1, weight2, weight3, scaled1, scaled2, scaled3;
   int i, today, outIdx, lookbackEMA, lookbackTotal;

   /* For an explanation of this function, please read:
    *
    * Stocks & Commodities V. 12:1 (11-19):
    *   Smoothing Data With Faster Moving Averages
    * Stocks & Commodities V. 12:2 (72-80):
    *   Smoothing Data With Less Lag
    *
    * Both magazine articles written by Patrick G. Mulloy
    *
    * Essentially, a TEMA of time serie 't' is:
    *   EMA1 = EMA(t,period)
    *   EMA2 = EMA(EMA(t,period),period)
    *   EMA3 = EMA(EMA(EMA(t,period),period))
    *   TEMA = 3*EMA1 - 3*EMA2 + EMA3
    *
    * TEMA offers a moving average with less lags then the
    * traditional EMA.
    *
    * Do not confuse a TEMA with EMA3. Both are called "Triple EMA"
    * in the litterature.
    *
    * DEMA is very similar (and from the same author).
    */

   /* Will change only on success. */
   *outNBElement = 0;
   *outBegIdx = 0;

   /* Adjust startIdx to account for the lookback period. */
   lookbackEMA = ema_lookback( optInTimePeriod );
   lookbackTotal = lookbackEMA * 3;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
      return TA_SUCCESS;

   /* No smoothing at period of 1: the output is a copy of the input
    * (same convention as TA_MA for every MAType). Explicit because the
    * 3*e1 - 3*e2 + e3 composition cancels exactly only without FMA
    * contraction; ARM64 fused multiply-add leaves ~1e-14 residue.
    */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx = startIdx;
      outIdx = 0;
      while( startIdx <= endIdx )
         outReal[outIdx++] = inReal[startIdx++];
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   /* The three EMA are computed in a single lockstep pass: each new
    * EMA1 value is immediately fed into EMA2, and each new EMA2 value
    * into EMA3. No temporary buffers are needed.
    *
    * The arithmetic order below is the bit-exactness contract
    * (do not reorder or fuse operations):
    *  - EMA recursion: beta*sum + x, a sum 1/k times the EMA: the k's sit in the
    *    combine's weights.
    *  - Each EMA's default seed is the sum of its first 'period'
    *    inputs, accumulated from 0.0 in input order (0.0+x is
    *    not x for x=-0.0), divided by the period.
    *  - The combine is the scaled EMA3, plus the scaled EMA1 less
    *    the scaled EMA2.
    *
    * In-place (inReal == outReal) is supported: outReal[outIdx]
    * is written only after inReal[startIdx+outIdx] was read.
    */
   emaBeta = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   optInK_1 = 1.0 - emaBeta;
   weight1 = 3.0 * optInK_1;
   weight2 = weight1 * optInK_1;
   weight3 = optInK_1 * optInK_1 * optInK_1;

   /* The first-bar seed does not move with startIdx: EMA1 starts on
    * inReal[0], each later EMA on the first value of the one feeding it.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevEMA1 = inReal[0] / optInK_1;
      today = 1;
      while( today <= startIdx-(lookbackEMA*2) )
         prevEMA1 = emaBeta * prevEMA1 + inReal[today++];
      prevEMA2 = prevEMA1 / optInK_1;
   }
   else
   {
      /* Seed EMA1 with a simple average of the first
       * 'period' price bars.
       */
      today = startIdx-lookbackTotal;
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
         tempReal += inReal[today++];
      prevEMA1 = (tempReal / optInTimePeriod) / optInK_1;

      /* Advance EMA1 alone through its unstable period, up to
       * the bar where EMA2 seeding begins.
       */
      while( today <= startIdx-(lookbackEMA*2) )
         prevEMA1 = emaBeta * prevEMA1 + inReal[today++];

      /* Seed EMA2 with a simple average of the first 'period'
       * EMA1 values, accumulated as EMA1 produces them.
       */
      tempReal = 0.0;
      tempReal += prevEMA1;
      i = optInTimePeriod-1;
      while( i-- > 0 )
      {
         prevEMA1 = emaBeta * prevEMA1 + inReal[today++];
         tempReal += prevEMA1;
      }
      prevEMA2 = (tempReal / optInTimePeriod) / optInK_1;
   }

   /* Advance EMA1 and EMA2 in lockstep through the unstable
    * period of EMA2, up to the bar where EMA3 seeding begins.
    */
   while( today <= startIdx-lookbackEMA )
   {
      prevEMA1 = emaBeta * prevEMA1 + inReal[today++];
      prevEMA2 = emaBeta * prevEMA2 + prevEMA1;
   }

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevEMA3 = prevEMA2 / optInK_1;
   }
   else
   {
      /* Seed EMA3 with a simple average of the first 'period'
       * EMA2 values, accumulated as EMA2 produces them.
       */
      tempReal = 0.0;
      tempReal += prevEMA2;
      i = optInTimePeriod-1;
      while( i-- > 0 )
      {
         prevEMA1 = emaBeta * prevEMA1 + inReal[today++];
         prevEMA2 = emaBeta * prevEMA2 + prevEMA1;
         tempReal += prevEMA2;
      }
      prevEMA3 = (tempReal / optInTimePeriod) / optInK_1;
   }

   /* Advance all three EMA in lockstep through the unstable
    * period of EMA3, up to the first output bar.
    */
   while( today <= startIdx )
   {
      prevEMA1 = emaBeta * prevEMA1 + inReal[today++];
      prevEMA2 = emaBeta * prevEMA2 + prevEMA1;
      prevEMA3 = emaBeta * prevEMA3 + prevEMA2;
   }

   /* Stable zone: keep advancing the three EMA in lockstep and
    * write the TEMA into the output.
    */
   scaled1 = weight1 * prevEMA1;
   scaled2 = weight2 * prevEMA2;
   scaled3 = weight3 * prevEMA3;
   outReal[0] = scaled3 + (scaled1 - scaled2);
   outIdx = 1;
   while( today <= endIdx )
   {
      prevEMA1 = emaBeta * prevEMA1 + inReal[today++];
      prevEMA2 = emaBeta * prevEMA2 + prevEMA1;
      prevEMA3 = emaBeta * prevEMA3 + prevEMA2;
      scaled1 = weight1 * prevEMA1;
      scaled2 = weight2 * prevEMA2;
      scaled3 = weight3 * prevEMA3;
      outReal[outIdx++] = scaled3 + (scaled1 - scaled2);
   }

   /* Succeed. Indicate where the output starts relative to
    * the caller input.
    */
   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
