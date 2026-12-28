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
 *  090426 MF,CC  Initial version (#347).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC  Fix #690. Faster: each output from the one two bars back.
 *
 */

int zlema_lookback(int optInTimePeriod)
{
   /* ZLEMA owns no TA_FUNC_UNST_ id. It borrows EMA's through this call, which
    * is why zlema.yaml must not declare `unstable_period`.
    */
   return (optInTimePeriod - 1) / 2 + ema_lookback( optInTimePeriod );
}

TA_RetCode zlema(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevMA;
   double emaBeta = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   double backMA, emaBeta2, held, emaK, emaBackK;
   double tempReal, tempK, newMA;
   int i, today, trailingIdx, outIdx, lag, lookbackTotal;

   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

   /* KEEP THIS ARITHMETIC EXACTLY AS WRITTEN -- the de-lag in one rounding
    * (2.0*c - l, not c + (c - l)), the seed sum accumulating from 0.0, and
    * ema.c's step. Together they make ZLEMA bit-for-bit equal to an EMA over a
    * materialised de-lagged series, which is the strongest gate this function
    * has. Reordering any one breaks that equality silently, and
    * the de-lag spelling is worth more than rounding noise: c + (c - l) rounds
    * twice, which is 5e-12 relative where 2c - l cancels.
    */

   lag = (optInTimePeriod - 1) / 2;
   lookbackTotal = zlema_lookback( optInTimePeriod );

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* No smoothing at period of 1: the output is a copy of the input, the
    * convention TA_MA applies to every MAType. Explicit, because at period 1
    * lag is 0 and the recursion below, at a beta of 0.0, does
    * not keep the sign of a -0.0 input. The unstable period still delays the
    * first output.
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

   *outBegIdx = startIdx;

   /* In-place safe (outReal == inReal): both of a bar's reads precede its
    * write, and trailingIdx >= outIdx + optInTimePeriod - 1, so the trailing
    * read never reaches a slot already written.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      today = lag;
      prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
      today++;
      trailingIdx++;
   }
   else
   {
      trailingIdx = startIdx - lookbackTotal;
      today = trailingIdx + lag;

      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
      {
         tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
         today++;
         trailingIdx++;
      }

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   /* 0, taken from emaBeta: Go hands out registers by what is still in use
    * here, and a plain 0.0 has the paired loop swap its two sums every pass. */
   backMA = emaBeta * 0.0;

   while( today <= startIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today++;
      trailingIdx++;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today <= endIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today++;
      trailingIdx++;
      outReal[outIdx++] = prevMA;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} two bars a pass, the sums trading places: no copy in the carried path */
TA_RetCode zlema_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevMA;
   double emaBeta = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   double backMA, emaBeta2, held, emaK, emaBackK;
   double tempReal, tempK, newMA;
   int i, today, trailingIdx, outIdx, lag, lookbackTotal;

   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

   lag = (optInTimePeriod - 1) / 2;
   lookbackTotal = zlema_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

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

   *outBegIdx = startIdx;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      today = lag;
      prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
      today++;
      trailingIdx++;
   }
   else
   {
      trailingIdx = startIdx - lookbackTotal;
      today = trailingIdx + lag;

      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
      {
         tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
         today++;
         trailingIdx++;
      }

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   backMA = emaBeta * 0.0;

   while( today < startIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = 2.0 * inReal[today+1] - inReal[trailingIdx+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      today += 2;
      trailingIdx += 2;
   }
   while( today <= startIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today++;
      trailingIdx++;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today < endIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = 2.0 * inReal[today+1] - inReal[trailingIdx+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      outReal[outIdx] = backMA;
      outReal[outIdx+1] = prevMA;
      outIdx += 2;
      today += 2;
      trailingIdx += 2;
   }
   if( today <= endIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      outReal[outIdx++] = backMA;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,TS} V8 gains nothing from pairs before the first output, and can make slower code of the loop after them */
/* PRAGMA TA_ALT={BATCH,JAVA} C2 unrolls the pairs before the first output past its registers */
/* PRAGMA TA_ALT={BATCH,CSHARP} pairs before the first output slow the output loop on x86-64, from bar 0 too */
TA_RetCode zlema_ALT2(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevMA;
   double emaBeta = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   double backMA, emaBeta2, held, emaK, emaBackK;
   double tempReal, tempK, newMA;
   int i, today, trailingIdx, outIdx, lag, lookbackTotal;

   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

   lag = (optInTimePeriod - 1) / 2;
   lookbackTotal = zlema_lookback( optInTimePeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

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

   *outBegIdx = startIdx;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      today = lag;
      prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
      today++;
      trailingIdx++;
   }
   else
   {
      trailingIdx = startIdx - lookbackTotal;
      today = trailingIdx + lag;

      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
      {
         tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
         today++;
         trailingIdx++;
      }

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   backMA = emaBeta * 0.0;

   while( today <= startIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today++;
      trailingIdx++;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today < endIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = 2.0 * inReal[today+1] - inReal[trailingIdx+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      outReal[outIdx] = backMA;
      outReal[outIdx+1] = prevMA;
      outIdx += 2;
      today += 2;
      trailingIdx += 2;
   }
   if( today <= endIdx )
   {
      tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      outReal[outIdx++] = backMA;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
