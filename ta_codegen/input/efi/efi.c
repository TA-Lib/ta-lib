/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin (@kevinlincg)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  081226 KL   Initial version (#206).
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC Fix #690. Faster: each output from the one two bars back.
 *
 */

int efi_lookback(int optInTimePeriod)
{
   /* One bar forms the first close-to-close change. */
   return 1 + ema_lookback( optInTimePeriod );
}

TA_RetCode efi(int startIdx, int endIdx,
   const double inClose[],
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevMA, emaBeta2, backMA, emaK, held, emaBackK;
   double emaBeta, tempReal, tempK, newMA, prevClose, force;
   int i, today, outIdx, lookbackTotal;

   /* Alexander Elder's Force Index (Trading for a Living, 1993): the one-bar
    * close-to-close move weighted by that bar's volume, then smoothed with an
    * EMA. Elder's 2-period reading is the short-term form and 13 the
    * intermediate-term one -- that is the parameter, not a second formula.
    *
    *    force[t] = ( close[t] - close[t-1] ) * volume[t]
    *    EFI      = EMA( force, optInTimePeriod )
    *
    * The arithmetic below is ema.c's with inReal[t] replaced by force[t], kept
    * in exactly that shape on purpose: the seed accumulates from 0.0 in the
    * same order, and the step is ema.c's. That order IS the
    * bit-exactness contract against the composed reference
    * in test_composite.c -- MOM, then MULT, then EMA -- so do not
    * tidy it. TRIX carries the same warning.
    *
    * Nothing on the data path divides by an input, so issue #112 is satisfied
    * structurally: a flat close gives force exactly 0.0 and output exactly
    * 0.0, and zero volume likewise. The only division is by the period, a
    * positive integer parameter.
    *
    * prevClose is carried in a scalar rather than re-read from inClose[t-1]
    * because the C API allows outReal to alias an input: at bar t the slot
    * holding close[t-1] may already have been overwritten by the output
    * written a bar earlier. cmou.c carries its trailing value for the same
    * reason.
    */

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = efi_lookback( optInTimePeriod );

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

   /* No smoothing at a period of 1: the output is the raw Force Index.
    * Explicit because the recursion, at a beta of 0.0, does
    * not keep the sign of a -0.0 force: a down bar on zero volume.
    */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx = startIdx;
      outIdx = 0;
      today = startIdx;
      prevClose = inClose[today-1];
      while( today <= endIdx )
      {
         force = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         outReal[outIdx] = force;
         outIdx = outIdx + 1;
         today = today + 1;
      }
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   emaBeta  = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

   *outBegIdx = startIdx;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevClose = inClose[0];
      force = (inClose[1] - prevClose) * inVolume[1];
      prevClose = inClose[1];
      prevMA = force;
      today = 2;
   }
   else
   {
      /* The first EMA value is a simple average of the first 'period' force
       * values; it then seeds the recursion. This is ema.c's seeding applied
       * to the force series rather than to the input array.
       */
      today = startIdx - lookbackTotal + 1;
      prevClose = inClose[today-1];
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
      {
         force = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         tempReal += force;
         today = today + 1;
      }

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   /* 0, taken from emaBeta: Go hands out registers by what is still in use
    * here, and a plain 0.0 has the paired loop swap its two sums every pass. */
   backMA = emaBeta * 0.0;

   while( today <= startIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today = today + 1;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today <= endIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      outReal[outIdx] = prevMA;
      outIdx = outIdx + 1;
      today = today + 1;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} two bars a pass, the sums trading places: no copy in the carried path */
TA_RetCode efi_ALT1(int startIdx, int endIdx,
   const double inClose[],
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevMA, emaBeta2, backMA, emaK, held, emaBackK;
   double emaBeta, tempReal, tempK, newMA, prevClose, force;
   int i, today, outIdx, lookbackTotal;

   lookbackTotal = efi_lookback( optInTimePeriod );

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
      prevClose = inClose[today-1];
      while( today <= endIdx )
      {
         force = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         outReal[outIdx] = force;
         outIdx = outIdx + 1;
         today = today + 1;
      }
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   emaBeta  = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

   *outBegIdx = startIdx;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevClose = inClose[0];
      force = (inClose[1] - prevClose) * inVolume[1];
      prevClose = inClose[1];
      prevMA = force;
      today = 2;
   }
   else
   {
      today = startIdx - lookbackTotal + 1;
      prevClose = inClose[today-1];
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
      {
         force = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         tempReal += force;
         today = today + 1;
      }

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   backMA = emaBeta * 0.0;

   while( today < startIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = (inClose[today+1] - prevClose) * inVolume[today+1];
      prevClose = inClose[today+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      today = today + 2;
   }
   while( today <= startIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today = today + 1;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today < endIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = (inClose[today+1] - prevClose) * inVolume[today+1];
      prevClose = inClose[today+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      outReal[outIdx] = backMA;
      outReal[outIdx+1] = prevMA;
      outIdx = outIdx + 2;
      today = today + 2;
   }
   if( today <= endIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      outReal[outIdx] = backMA;
      outIdx = outIdx + 1;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,TS} V8 gains nothing from pairs before the first output, and can make slower code of the loop after them */
/* PRAGMA TA_ALT={BATCH,GO} pairs before the first output slow the output loop on x86-64, from bar 0 too */
/* PRAGMA TA_ALT={BATCH,JAVA} pairs before the first output slow the output loop on x86-64, from bar 0 too */
TA_RetCode efi_ALT2(int startIdx, int endIdx,
   const double inClose[],
   const double inVolume[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double prevMA, emaBeta2, backMA, emaK, held, emaBackK;
   double emaBeta, tempReal, tempK, newMA, prevClose, force;
   int i, today, outIdx, lookbackTotal;

   lookbackTotal = efi_lookback( optInTimePeriod );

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
      prevClose = inClose[today-1];
      while( today <= endIdx )
      {
         force = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         outReal[outIdx] = force;
         outIdx = outIdx + 1;
         today = today + 1;
      }
      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   emaBeta  = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

   *outBegIdx = startIdx;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevClose = inClose[0];
      force = (inClose[1] - prevClose) * inVolume[1];
      prevClose = inClose[1];
      prevMA = force;
      today = 2;
   }
   else
   {
      today = startIdx - lookbackTotal + 1;
      prevClose = inClose[today-1];
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
      {
         force = (inClose[today] - prevClose) * inVolume[today];
         prevClose = inClose[today];
         tempReal += force;
         today = today + 1;
      }

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   backMA = emaBeta * 0.0;

   while( today <= startIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      today = today + 1;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today < endIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      prevClose = inClose[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = (inClose[today+1] - prevClose) * inVolume[today+1];
      prevClose = inClose[today+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      outReal[outIdx] = backMA;
      outReal[outIdx+1] = prevMA;
      outIdx = outIdx + 2;
      today = today + 2;
   }
   if( today <= endIdx )
   {
      tempReal = (inClose[today] - prevClose) * inVolume[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      outReal[outIdx] = backMA;
      outIdx = outIdx + 1;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
