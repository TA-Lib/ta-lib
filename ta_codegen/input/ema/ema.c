/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  080926 MF,CC Explicit no-smoothing copy at a period of 1.
 *  081026 MF,CC Fold the internal variant into EMA (issue #183).
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC Fix #690. Faster: each output from the one two bars back.
 *  123026 MF,CC Faster in TypeScript: the same doubles without an emulated fma.
 *
 */

int ema_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1
   + TA_UNSTABLE( TA_FUNC_UNST_EMA, ta_auto_stabilization_ema(K, optInTimePeriod) );
}

TA_RetCode ema(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double prevMA, emaBeta2, backMA, emaK, held, emaBackK;
   double emaBeta, tempReal, tempK, newMA;
   int i, today, outIdx, lookbackTotal;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = ema_lookback( optInTimePeriod );

   /* After the lookback call: a double live across a call is saved and
    * restored around every fma call of the loops below, one more instruction
    * per bar.
    *
    * The EMA taken two bars back: beta^2 times the output before last, plus
    * the last two inputs at weights emaBackK and emaK. Split 1 - beta^2 as
    * rounded between them, one to beta: a flat input shows a sum that is off 1,
    * and an input that alternates in sign a ratio that is off beta, many times
    * over.
    *
    * Keep tempK in a statement of its own: inside the sum it is one more fused
    * operation a bar. Write held ahead of the fused step: where that is a
    * library call, nothing then has to survive it.
    */
   emaBeta  = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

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

   /* No smoothing at period of 1: the output is a copy of the input
    * (same convention as TA_MA for every MAType). Explicit because the
    * recursion below, at a beta of 0.0, does not keep the
    * sign of a -0.0 input. The unstable period still delays the first
    * output.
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

   /* The first-bar seed does not move with startIdx. */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevMA = inReal[0];
      today = 1;
   }
   else
   {
      today = startIdx-lookbackTotal;
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
         tempReal += inReal[today++];

      prevMA = tempReal / optInTimePeriod;
   }

   /* Makes the first step the one-bar form, emaBeta*prevMA + emaK*x. */
   held   = emaBeta * prevMA;
   /* 0, taken from emaBeta: Go hands out registers by what is still in use
    * here, and a plain 0.0 has the paired loop swap its two sums every pass. */
   backMA = emaBeta * 0.0;

   while( today <= startIdx )
   {
      tempReal = inReal[today++];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   while( today <= endIdx )
   {
      tempReal = inReal[today++];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
      outReal[outIdx++] = prevMA;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} two bars a pass, the sums trading places: no copy in the carried path */
TA_RetCode ema_ALT1(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double prevMA, emaBeta2, backMA, emaK, held, emaBackK;
   double emaBeta, tempReal, tempK;
   int i, today, outIdx, lookbackTotal;

   lookbackTotal = ema_lookback( optInTimePeriod );

   emaBeta  = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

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
      prevMA = inReal[0];
      today = 1;
   }
   else
   {
      today = startIdx-lookbackTotal;
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
         tempReal += inReal[today++];

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   backMA = emaBeta * 0.0;

   while( today < startIdx )
   {
      tempReal = inReal[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = inReal[today+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      today += 2;
   }

   /* An even count ends at startIdx: the loop below takes that bar. */
   outIdx = 0;
   if( today > startIdx )
      outReal[outIdx++] = prevMA;

   while( today < endIdx )
   {
      tempReal = inReal[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = inReal[today+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      outReal[outIdx] = backMA;
      outReal[outIdx+1] = prevMA;
      outIdx += 2;
      today += 2;
   }
   if( today <= endIdx )
   {
      tempK = emaK * inReal[today];
      outReal[outIdx++] = emaBeta2 * backMA + (held + tempK);
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,TS} finds the same doubles as fma with plain sums: emulating one costs more than the rest of the bar */
TA_RetCode ema_ALT2(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double prevMA, emaBeta2, backMA, emaK, held, emaBackK;
   double emaBeta, tempReal, tempK, newMA;
   double betaHigh, betaLow, limit, margin, gridAvg, gridIn;
   double bar0, bar1, avg0, avg1, high0, high1, low0, low1, in0, in1, inHigh, part;
   double avgHigh0, avgHigh1, avgLow0, avgLow1;
   int i, today, outIdx, lookbackTotal, shortBeta;

   lookbackTotal = ema_lookback( optInTimePeriod );

   emaBeta  = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   emaBeta2 = emaBeta * emaBeta;
   emaBackK = 1.0 - emaBeta2;
   emaK     = emaBackK / (1.0 + emaBeta);
   emaBackK = emaBackK - emaK;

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
      prevMA = inReal[0];
      today = 1;
   }
   else
   {
      today = startIdx-lookbackTotal;
      i = optInTimePeriod;
      tempReal = 0.0;
      while( i-- > 0 )
         tempReal += inReal[today++];

      prevMA = tempReal / optInTimePeriod;
   }

   held   = emaBeta * prevMA;
   backMA = emaBeta * 0.0;

   while( today <= startIdx )
   {
      tempReal = inReal[today++];
      tempK = emaK * tempReal;
      newMA = held + tempK;
      held = emaBackK * tempReal;
      newMA = emaBeta2 * backMA + newMA;
      backMA = prevMA;
      prevMA = newMA;
   }

   outReal[0] = prevMA;
   outIdx = 1;

   /* The inner loop below finds fma's double without an fma. Everything sits on
    * a grid set by `limit`, a power of two about 16 times the average: beta2 and
    * the average split into a high part, whose product and sum high0 are exact,
    * and a rest low0, whose own rounding stays under half of `margin`: split the
    * rounded average, because a low0 passed on unrounded grows every pair. When
    * low0 - margin and low0 + margin round high0 to one double, that is fma's.
    * Otherwise nothing of the pair is kept, and the fma loop takes it and sets
    * the grid again.
    * Keep each product there in a statement of its own: one written inside a
    * sum is turned back into an fma. */
   betaHigh = (emaBeta2 + 201326592.0) - 201326592.0;
   betaLow  = emaBeta2 - betaHigh;

   /* Here beta2 has so few bits that results often land halfway between two
    * doubles, which only fma settles. */
   shortBeta = (optInTimePeriod == 3) || (optInTimePeriod == 7) || (optInTimePeriod == 15);

   while( today < endIdx )
   {
      tempReal = inReal[today];
      tempK = emaK * tempReal;
      backMA = emaBeta2 * backMA + (held + tempK);
      held = emaBackK * tempReal;
      tempReal = inReal[today+1];
      tempK = emaK * tempReal;
      prevMA = emaBeta2 * prevMA + (held + tempK);
      held = emaBackK * tempReal;
      outReal[outIdx] = backMA;
      outReal[outIdx+1] = prevMA;
      outIdx += 2;
      today += 2;

      /* 16 times the power of two at or below prevMA (Rump). */
      limit = 4503599627370497.0 * fabs(prevMA);
      part  = limit * 0.99999999999999988897769753748;
      limit = 16.0 * (limit - part);
      if( shortBeta || !(limit > 1.0e-270 && fabs(backMA) < limit) )
         continue;

      gridAvg  = limit * 201326592.0;
      gridIn   = limit * 6.0;
      margin   = limit * 2.6469779601696886e-23;
      avgHigh0 = (backMA + gridAvg) - gridAvg;
      avgLow0  = backMA - avgHigh0;
      avgHigh1 = (prevMA + gridAvg) - gridAvg;
      avgLow1  = prevMA - avgHigh1;

      while( today < endIdx )
      {
         bar0 = inReal[today];
         bar1 = inReal[today+1];

         in0    = emaK * bar0;
         in0    = held + in0;
         inHigh = (in0 + gridIn) - gridIn;
         high0  = betaHigh * avgHigh0;
         high0  = high0 + inHigh;
         low0   = betaLow * avgHigh0;
         low0   = low0 + (in0 - inHigh);
         part   = emaBeta2 * avgLow0;
         low0   = low0 + part;

         in1    = emaK * bar1;
         tempK  = emaBackK * bar0;
         in1    = tempK + in1;
         inHigh = (in1 + gridIn) - gridIn;
         high1  = betaHigh * avgHigh1;
         high1  = high1 + inHigh;
         low1   = betaLow * avgHigh1;
         low1   = low1 + (in1 - inHigh);
         part   = emaBeta2 * avgLow1;
         low1   = low1 + part;

         avg0 = high0 + (low0 - margin);
         avg1 = high1 + (low1 - margin);
         if( !(high0 < limit && high0 > -limit && high1 < limit && high1 > -limit) ||
            high0 + (low0 + margin) != avg0 || high1 + (low1 + margin) != avg1 )
         break;

         held     = emaBackK * bar1;
         part     = high0 + low0;
         avgHigh0 = (part + gridAvg) - gridAvg;
         avgLow0  = avg0 - avgHigh0;
         part     = high1 + low1;
         avgHigh1 = (part + gridAvg) - gridAvg;
         avgLow1  = avg1 - avgHigh1;
         backMA   = avg0;
         prevMA   = avg1;
         outReal[outIdx] = avg0;
         outReal[outIdx+1] = avg1;
         outIdx += 2;
         today += 2;
      }
   }
   if( today <= endIdx )
   {
      tempK = emaK * inReal[today];
      outReal[outIdx++] = emaBeta2 * backMA + (held + tempK);
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
