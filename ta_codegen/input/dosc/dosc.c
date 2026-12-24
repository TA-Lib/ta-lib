/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100626 KL,CC  Initial version (#479).
 *  101026 MF,CC  The EMA betas stay as the divide wrote them above a
 *                period of 2.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  RSI's 50 once its smoothed total decays below the smallest
 *                normal double (#633).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of the signal total (#690).
 *
 */

int dosc_lookback(int optInTimePeriod, int optInFirstPeriod, int optInSecondPeriod, int optInSignalPeriod)
{
   /* Keep every term a callee's lookback call: that is how DOSC inherits
    * TA_FUNC_UNST_RSI and TA_FUNC_UNST_EMA with no id of its own. The EMA
    * term counts twice, once per smoothing stage.
    */
   return rsi_lookback( optInTimePeriod )
   + ema_lookback( optInFirstPeriod )
   + ema_lookback( optInSecondPeriod )
   + sma_lookback( optInSignalPeriod );
}

TA_RetCode dosc(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int optInFirstPeriod,
   int optInSecondPeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double k1, beta1, k2, beta2;
   double invPeriod, prevGain, prevLoss, prevValue;
   double gainDelta, tempValue1, tempValue2;
   double rsiValue, ema1, ema2, sum1, sum2, sumSignal, trailingDS;
   int lookbackTotal, lookbackRSI, lookbackEMA1, lookbackEMA2, skipRSI;
   int today, i, outIdx, rsiBar;
   int nRsi, n1, n2;
   int runEndIdx, resumInterval;
   double t0, t1, t2, t3;

   /* Constance Brown's "triple smoothed derivative of RSI plotted as a
    * histogram" (MTA Journal, 1994): MACD's histogram construction applied to
    * a double-smoothed RSI.
    *
    *    S1_t   = EMA(RSI(x, t), f)_t
    *    DS_t   = EMA(S1, s)_t
    *    DOSC_t = DS_t - SMA(DS, g)_t
    *
    * That is TA_RSI -> TA_EMA -> TA_EMA -> TA_SMA -> TA_SUB, equal bit for bit
    * but for the EMA stages, which take one bar a step where TA_EMA pairs
    * them. Every stage boundary is the callee's LOOKBACK, not (period-1): a
    * warm unstable period then folds in.
    *
    * Compare the counters BEFORE subtracting them: the Rust backend renders
    * them usize, where `n = nRsi - skipRSI; if( n >= 0 )` underflows.
    */

   /* This ptr will point on a circular buffer of at least
    * "optInSignalPeriod" element.
    */
   CIRCBUF_PROLOG(dsBuffer,double,32);

   lookbackTotal = dosc_lookback( optInTimePeriod, optInFirstPeriod,
      optInSecondPeriod, optInSignalPeriod );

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

   CIRCBUF_INIT( dsBuffer, double, optInSignalPeriod );

   lookbackRSI  = rsi_lookback( optInTimePeriod );
   lookbackEMA1 = ema_lookback( optInFirstPeriod );
   lookbackEMA2 = ema_lookback( optInSecondPeriod );

   /* The RSI values the composed chain never publishes. Derive the count
    * from the lookback, never from TA_GetUnstablePeriod: under the Auto
    * levels it is a function of the period.
    */
   skipRSI = lookbackRSI - optInTimePeriod;

   /* k and beta must sum to exactly 1.0, or a flat input drifts off its
    * level. Each subtraction is exact only from an operand in [0.5,1): at a
    * period of 2 that is k, above it beta. Above it beta stays as the divide
    * wrote it: a register last written by a subtraction costs each FMA
    * reading it one more cycle on Intel P-cores.
    */
   beta1 = ((double)(optInFirstPeriod - 1)) / ((double)(optInFirstPeriod + 1));
   k1    = 1.0 - beta1;
   if( beta1 < 0.5 ) beta1 = 1.0 - k1;
   beta2 = ((double)(optInSecondPeriod - 1)) / ((double)(optInSecondPeriod + 1));
   k2    = 1.0 - beta2;
   if( beta2 < 0.5 ) beta2 = 1.0 - k2;

   ema1 = 0.0;
   ema2 = 0.0;
   sum1 = 0.0;
   sum2 = 0.0;
   sumSignal = 0.0;
   nRsi = 0;

   invPeriod = 1.0 / (double)optInTimePeriod;
   today = startIdx - lookbackTotal;
   rsiBar = today + optInTimePeriod;
   prevValue = inReal[today];
   prevGain = 0.0;
   prevLoss = 0.0;
   today = today + 1;
   for( i = optInTimePeriod; i > 0; i-- )
   {
      tempValue1 = inReal[today];
      today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      prevValue  = tempValue1;
      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
   }
   prevLoss *= invPeriod;
   prevGain *= invPeriod;

   tempValue1 = prevGain+prevLoss;
   if( tempValue1 >= 2.2250738585072014e-308 )
      rsiValue = 100.0*(prevGain/tempValue1);
   else
      rsiValue = 50.0;

   /* The first-bar seed: each EMA starts on its feeder's first value where
    * the default seeds it. The RSI keeps its own seed and window.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      while( rsiBar < startIdx )
      {
         if( nRsi >= skipRSI )
         {
            n1 = nRsi - skipRSI;
            if( n1 == 0 )
               ema1 = rsiValue;
            else
               ema1 = k1 * rsiValue + beta1 * ema1;

            if( n1 >= lookbackEMA1 )
            {
               n2 = n1 - lookbackEMA1;
               if( n2 == 0 )
                  ema2 = ema1;
               else
                  ema2 = k2 * ema1 + beta2 * ema2;

               if( n2 >= lookbackEMA2 )
               {
                  dsBuffer[dsBuffer_Idx] = ema2;
                  sumSignal = sumSignal + ema2;
                  CIRCBUF_NEXT(dsBuffer);
               }
            }
         }
         nRsi = nRsi + 1;

         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue  = tempValue1;
         prevLoss *= (double)(optInTimePeriod-1);
         prevGain *= (double)(optInTimePeriod-1);
         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain+prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 )
            rsiValue = 100.0*(prevGain/tempValue1);
         else
            rsiValue = 50.0;
         rsiBar = rsiBar + 1;
      }
   }
   else
   {
      /* Warm-up. Feeds every RSI value before startIdx through the chain and
       * leaves rsiValue holding startIdx's own. Nothing is emitted here: the
       * first bar whose signal window is full is startIdx, by construction of
       * the lookback.
       */
      while( rsiBar < startIdx )
      {
         if( nRsi >= skipRSI )
         {
            n1 = nRsi - skipRSI;
            if( n1 < optInFirstPeriod )
            {
               sum1 = sum1 + rsiValue;
               if( n1 == optInFirstPeriod - 1 )
                  ema1 = sum1 / optInFirstPeriod;
            }
            else
               ema1 = k1 * rsiValue + beta1 * ema1;

            if( n1 >= lookbackEMA1 )
            {
               n2 = n1 - lookbackEMA1;
               if( n2 < optInSecondPeriod )
               {
                  sum2 = sum2 + ema1;
                  if( n2 == optInSecondPeriod - 1 )
                     ema2 = sum2 / optInSecondPeriod;
               }
               else
                  ema2 = k2 * ema1 + beta2 * ema2;

               if( n2 >= lookbackEMA2 )
               {
                  dsBuffer[dsBuffer_Idx] = ema2;
                  sumSignal = sumSignal + ema2;
                  CIRCBUF_NEXT(dsBuffer);
               }
            }
         }
         nRsi = nRsi + 1;

         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue  = tempValue1;
         prevLoss *= (double)(optInTimePeriod-1);
         prevGain *= (double)(optInTimePeriod-1);
         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain+prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 )
            rsiValue = 100.0*(prevGain/tempValue1);
         else
            rsiValue = 50.0;
         rsiBar = rsiBar + 1;
      }
   }

   /* The first output. Every stage is past its seed here, even at periods
    * 2/2/2/2, so the store below and the one in the stable loop are
    * unconditional. Keep them so: under a guard, the managed peek frames
    * seed a dead output local.
    */
   ema1 = k1 * rsiValue + beta1 * ema1;
   ema2 = k2 * ema1 + beta2 * ema2;
   dsBuffer[dsBuffer_Idx] = ema2;
   sumSignal = sumSignal + ema2;
   outReal[0] = ema2 - sumSignal / (double)optInSignalPeriod;
   outIdx = 1;
   CIRCBUF_NEXT(dsBuffer);
   trailingDS = dsBuffer[dsBuffer_Idx];

   resumInterval = 4096;
   while( resumInterval < 32 * optInSignalPeriod )
      resumInterval <<= 1;
   runEndIdx = startIdx + resumInterval - 1;

   /* Stable zone. */
   while( today <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;
      while( today <= runEndIdx )
      {
         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue  = tempValue1;

         prevLoss *= (double)(optInTimePeriod-1);
         prevGain *= (double)(optInTimePeriod-1);
         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;

         tempValue1 = prevGain+prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 )
            rsiValue = 100.0*(prevGain/tempValue1);
         else
            rsiValue = 50.0;

         ema1 = k1 * rsiValue + beta1 * ema1;
         ema2 = k2 * ema1 + beta2 * ema2;

         dsBuffer[dsBuffer_Idx] = ema2;
         sumSignal = sumSignal + (ema2 - trailingDS);
         outReal[outIdx] = ema2 - sumSignal / (double)optInSignalPeriod;
         outIdx = outIdx + 1;
         CIRCBUF_NEXT(dsBuffer);
         trailingDS = dsBuffer[dsBuffer_Idx];
      }

      /* sma.c's re-sum of the previous window, in its order: the ring's
       * current slot holds the oldest value.
       */
      if( today <= endIdx )
      {
         t0 = dsBuffer[dsBuffer_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         i = dsBuffer_Idx + 1;
         while( i + 3 < optInSignalPeriod )
         {
            t1 += dsBuffer[i];
            t2 += dsBuffer[i + 1];
            t3 += dsBuffer[i + 2];
            t0 += dsBuffer[i + 3];
            i += 4;
         }
         if( i < optInSignalPeriod )
            t1 += dsBuffer[i];
         if( i + 1 < optInSignalPeriod )
            t2 += dsBuffer[i + 1];
         if( i + 2 < optInSignalPeriod )
            t3 += dsBuffer[i + 2];
         for( i = (optInSignalPeriod - dsBuffer_Idx) & 3; i > 0; i-- )
         {
            tempValue1 = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempValue1;
         }
         i = 0;
         while( i + 3 < dsBuffer_Idx )
         {
            t0 += dsBuffer[i];
            t1 += dsBuffer[i + 1];
            t2 += dsBuffer[i + 2];
            t3 += dsBuffer[i + 3];
            i += 4;
         }
         if( i < dsBuffer_Idx )
            t0 += dsBuffer[i];
         if( i + 1 < dsBuffer_Idx )
            t1 += dsBuffer[i + 1];
         if( i + 2 < dsBuffer_Idx )
            t2 += dsBuffer[i + 2];
         for( i = dsBuffer_Idx & 3; i > 0; i-- )
         {
            tempValue1 = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempValue1;
         }
         sumSignal = (t0+t1)+(t2+t3);
         runEndIdx = today + resumInterval - 1;
      }
   }

   CIRCBUF_DESTROY(dsBuffer);

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* The stream re-sums on sma.c's stream schedule; every other line is the
 * batch body's.
 */
/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode dosc_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int optInFirstPeriod,
   int optInSecondPeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double k1, beta1, k2, beta2;
   double invPeriod, prevGain, prevLoss, prevValue;
   double gainDelta, tempValue1, tempValue2;
   double rsiValue, ema1, ema2, sum1, sum2, sumSignal, signalSum, trailingDS;
   int lookbackTotal, lookbackRSI, lookbackEMA1, lookbackEMA2, skipRSI;
   int today, i, outIdx, rsiBar;
   int nRsi, n1, n2;
   int resumInterval, barsUntilResum;
   double t0, t1, t2, t3;

   CIRCBUF_PROLOG(dsBuffer,double,32);

   lookbackTotal = dosc_lookback( optInTimePeriod, optInFirstPeriod,
      optInSecondPeriod, optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( dsBuffer, double, optInSignalPeriod );

   lookbackRSI  = rsi_lookback( optInTimePeriod );
   lookbackEMA1 = ema_lookback( optInFirstPeriod );
   lookbackEMA2 = ema_lookback( optInSecondPeriod );

   skipRSI = lookbackRSI - optInTimePeriod;

   beta1 = ((double)(optInFirstPeriod - 1)) / ((double)(optInFirstPeriod + 1));
   k1    = 1.0 - beta1;
   if( beta1 < 0.5 ) beta1 = 1.0 - k1;
   beta2 = ((double)(optInSecondPeriod - 1)) / ((double)(optInSecondPeriod + 1));
   k2    = 1.0 - beta2;
   if( beta2 < 0.5 ) beta2 = 1.0 - k2;

   ema1 = 0.0;
   ema2 = 0.0;
   sum1 = 0.0;
   sum2 = 0.0;
   sumSignal = 0.0;
   nRsi = 0;

   invPeriod = 1.0 / (double)optInTimePeriod;
   today = startIdx - lookbackTotal;
   rsiBar = today + optInTimePeriod;
   prevValue = inReal[today];
   prevGain = 0.0;
   prevLoss = 0.0;
   today = today + 1;
   for( i = optInTimePeriod; i > 0; i-- )
   {
      tempValue1 = inReal[today];
      today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      prevValue  = tempValue1;
      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
   }
   prevLoss *= invPeriod;
   prevGain *= invPeriod;

   tempValue1 = prevGain+prevLoss;
   if( tempValue1 >= 2.2250738585072014e-308 )
      rsiValue = 100.0*(prevGain/tempValue1);
   else
      rsiValue = 50.0;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      while( rsiBar < startIdx )
      {
         if( nRsi >= skipRSI )
         {
            n1 = nRsi - skipRSI;
            if( n1 == 0 )
               ema1 = rsiValue;
            else
               ema1 = k1 * rsiValue + beta1 * ema1;

            if( n1 >= lookbackEMA1 )
            {
               n2 = n1 - lookbackEMA1;
               if( n2 == 0 )
                  ema2 = ema1;
               else
                  ema2 = k2 * ema1 + beta2 * ema2;

               if( n2 >= lookbackEMA2 )
               {
                  dsBuffer[dsBuffer_Idx] = ema2;
                  sumSignal = sumSignal + ema2;
                  CIRCBUF_NEXT(dsBuffer);
               }
            }
         }
         nRsi = nRsi + 1;

         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue  = tempValue1;
         prevLoss *= (double)(optInTimePeriod-1);
         prevGain *= (double)(optInTimePeriod-1);
         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain+prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 )
            rsiValue = 100.0*(prevGain/tempValue1);
         else
            rsiValue = 50.0;
         rsiBar = rsiBar + 1;
      }
   }
   else
   {
      while( rsiBar < startIdx )
      {
         if( nRsi >= skipRSI )
         {
            n1 = nRsi - skipRSI;
            if( n1 < optInFirstPeriod )
            {
               sum1 = sum1 + rsiValue;
               if( n1 == optInFirstPeriod - 1 )
                  ema1 = sum1 / optInFirstPeriod;
            }
            else
               ema1 = k1 * rsiValue + beta1 * ema1;

            if( n1 >= lookbackEMA1 )
            {
               n2 = n1 - lookbackEMA1;
               if( n2 < optInSecondPeriod )
               {
                  sum2 = sum2 + ema1;
                  if( n2 == optInSecondPeriod - 1 )
                     ema2 = sum2 / optInSecondPeriod;
               }
               else
                  ema2 = k2 * ema1 + beta2 * ema2;

               if( n2 >= lookbackEMA2 )
               {
                  dsBuffer[dsBuffer_Idx] = ema2;
                  sumSignal = sumSignal + ema2;
                  CIRCBUF_NEXT(dsBuffer);
               }
            }
         }
         nRsi = nRsi + 1;

         tempValue1 = inReal[today];
         today = today + 1;
         tempValue2 = tempValue1 - prevValue;
         prevValue  = tempValue1;
         prevLoss *= (double)(optInTimePeriod-1);
         prevGain *= (double)(optInTimePeriod-1);
         gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
         prevGain += gainDelta;
         prevLoss += gainDelta - tempValue2;
         prevLoss *= invPeriod;
         prevGain *= invPeriod;
         tempValue1 = prevGain+prevLoss;
         if( tempValue1 >= 2.2250738585072014e-308 )
            rsiValue = 100.0*(prevGain/tempValue1);
         else
            rsiValue = 50.0;
         rsiBar = rsiBar + 1;
      }
   }

   ema1 = k1 * rsiValue + beta1 * ema1;
   ema2 = k2 * ema1 + beta2 * ema2;
   dsBuffer[dsBuffer_Idx] = ema2;
   sumSignal = sumSignal + ema2;
   outReal[0] = ema2 - sumSignal / (double)optInSignalPeriod;
   outIdx = 1;
   CIRCBUF_NEXT(dsBuffer);
   trailingDS = dsBuffer[dsBuffer_Idx];

   resumInterval = 4096;
   while( resumInterval < 32 * optInSignalPeriod )
      resumInterval <<= 1;
   barsUntilResum = resumInterval;

   while( today <= endIdx )
   {
      barsUntilResum--;
      if( TA_UNLIKELY(barsUntilResum <= 0) )
      {
         barsUntilResum = resumInterval;
         t0 = dsBuffer[dsBuffer_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         i = dsBuffer_Idx + 1;
         while( i + 3 < optInSignalPeriod )
         {
            t1 += dsBuffer[i];
            t2 += dsBuffer[i + 1];
            t3 += dsBuffer[i + 2];
            t0 += dsBuffer[i + 3];
            i += 4;
         }
         if( i < optInSignalPeriod )
            t1 += dsBuffer[i];
         if( i + 1 < optInSignalPeriod )
            t2 += dsBuffer[i + 1];
         if( i + 2 < optInSignalPeriod )
            t3 += dsBuffer[i + 2];
         for( i = (optInSignalPeriod - dsBuffer_Idx) & 3; i > 0; i-- )
         {
            tempValue1 = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempValue1;
         }
         i = 0;
         while( i + 3 < dsBuffer_Idx )
         {
            t0 += dsBuffer[i];
            t1 += dsBuffer[i + 1];
            t2 += dsBuffer[i + 2];
            t3 += dsBuffer[i + 3];
            i += 4;
         }
         if( i < dsBuffer_Idx )
            t0 += dsBuffer[i];
         if( i + 1 < dsBuffer_Idx )
            t1 += dsBuffer[i + 1];
         if( i + 2 < dsBuffer_Idx )
            t2 += dsBuffer[i + 2];
         for( i = dsBuffer_Idx & 3; i > 0; i-- )
         {
            tempValue1 = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempValue1;
         }
         sumSignal = (t0+t1)+(t2+t3);
      }
      tempValue1 = inReal[today];
      today = today + 1;
      tempValue2 = tempValue1 - prevValue;
      prevValue  = tempValue1;

      prevLoss *= (double)(optInTimePeriod-1);
      prevGain *= (double)(optInTimePeriod-1);
      gainDelta = tempValue2 > 0.0 ? tempValue2 : 0.0;
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
      prevLoss *= invPeriod;
      prevGain *= invPeriod;

      tempValue1 = prevGain+prevLoss;
      if( tempValue1 >= 2.2250738585072014e-308 )
         rsiValue = 100.0*(prevGain/tempValue1);
      else
         rsiValue = 50.0;

      ema1 = k1 * rsiValue + beta1 * ema1;
      ema2 = k2 * ema1 + beta2 * ema2;

      dsBuffer[dsBuffer_Idx] = ema2;
      signalSum = sumSignal + (ema2 - trailingDS);
      sumSignal = signalSum;
      outReal[outIdx] = ema2 - signalSum / (double)optInSignalPeriod;
      outIdx = outIdx + 1;
      CIRCBUF_NEXT(dsBuffer);
      trailingDS = dsBuffer[dsBuffer_Idx];
   }

   CIRCBUF_DESTROY(dsBuffer);

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
