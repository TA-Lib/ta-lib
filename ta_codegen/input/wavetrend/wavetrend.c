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
 *  100626 KL,CC  Initial version (#476).
 *  101126 MF,CC  The EMA betas stay as the divide wrote them above a
 *                period of 2. The fixpoint test waits for a seeded
 *                average.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122226 MF,CC  Fix #690. Faster: the last two averages carried unscaled.
 *
 */

int wavetrend_lookback(int optInChannelPeriod, int optInAveragePeriod, int optInSignalPeriod)
{
   /* Keep every term a callee's own lookback: that is how WAVETREND inherits
    * TA_FUNC_UNST_EMA, once per exponential stage.
    */
   return ema_lookback( optInChannelPeriod )
   + ema_lookback( optInChannelPeriod )
   + ema_lookback( optInAveragePeriod )
   + sma_lookback( optInSignalPeriod );
}

TA_RetCode wavetrend(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInChannelPeriod,
   int optInAveragePeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outWT1[],
   double outWT2[])
{
   double k1, beta1, k2, beta2;
   double devScale, wt1Sum;
   double ap, esa, dev, d, ci, wt1;
   double prevAp, prevEsa, num, scaledDev;
   double sumEsa, sumD, sumCi, sumSignal, tempReal;
   double t0, t1, t2, t3;
   int lookbackTotal, lookbackChannel, lookbackAverage;
   int today, outIdx, j, runEndIdx, resumInterval;
   int nAp, nDev, nCi;

   /* LazyBear's WaveTrend Oscillator (TradingView, 2014), lines 14 to 21: the
    * typical price's distance from its own exponential average, normalised by
    * an exponential average of that distance's absolute value and by Lambert's
    * CCI constant, then smoothed.
    *
    *    ap  = (H + L + C)/3
    *    esa = EMA(ap, n1)
    *    d   = EMA(|ap - esa|, n1)
    *    ci  = (ap - esa) / (0.015 * d)
    *    WT1 = EMA(ci, n2)        WT2 = SMA(WT1, n3)
    *
    * The middle stage is an exponential CCI, not TA_CCI: cci.c averages with
    * an SMA and takes the mean deviation around that window's own SMA, where
    * this uses two exponential averages.
    *
    * Agrees with the composed chain to rounding: each stage seeds as
    * ema.c and sma.c do, and each stage boundary is the callee's LOOKBACK,
    * never (period-1), or an EMA unstable period breaks it.
    */

   /* This ptr will point on a circular buffer of at least
    * "optInSignalPeriod" element.
    */
   CIRCBUF_PROLOG(wtBuffer,double,32);

   lookbackTotal = wavetrend_lookback( optInChannelPeriod, optInAveragePeriod,
      optInSignalPeriod );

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

   CIRCBUF_INIT( wtBuffer, double, optInSignalPeriod );

   lookbackChannel = ema_lookback( optInChannelPeriod );
   lookbackAverage = ema_lookback( optInAveragePeriod );

   /* k1 and beta1 sum to exactly 1.0. Each subtraction is exact only from an
    * operand in [0.5,1): at a period of 2 or less that is k, above it beta.
    * Above a period of 2 beta stays as the divide wrote it: a register last
    * written by a subtraction costs each FMA reading it one more cycle on Intel
    * P-cores.
    */
   beta1 = ((double)(optInChannelPeriod - 1)) / ((double)(optInChannelPeriod + 1));
   k1    = 1.0 - beta1;
   if( beta1 < 0.5 ) beta1 = 1.0 - k1;
   beta2 = ((double)(optInAveragePeriod - 1)) / ((double)(optInAveragePeriod + 1));
   k2    = 1.0 - beta2;
   devScale = 0.015 * k1;

   esa = 0.0;
   d = 0.0;
   ci = 0.0;
   wt1 = 0.0;
   wt1Sum = 0.0;
   sumEsa = 0.0;
   sumD = 0.0;
   sumCi = 0.0;
   sumSignal = 0.0;
   nAp = 0;

   prevAp = 0.0;
   prevEsa = 0.0;

   /* The first-bar seed does not move with startIdx: esa starts on bar 0,
    * each later stage on its feeder's value where the default seeds it, and
    * from bar 1 on prevEsa is an average, so the fixpoint test needs no count.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      today = 0;
      while( today <= startIdx )
      {
         ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;

         if( nAp == 0 )
            esa = ap;
         else
            esa = k1 * ap + beta1 * esa;

         if( nAp >= startIdx - lookbackTotal + lookbackChannel )
         {
            num = ap - esa;
            if( ap == prevAp && esa == prevEsa )
               num = 0.0;

            dev = fabs( num );

            if( nAp == startIdx - lookbackTotal + lookbackChannel )
               d = dev / k1;
            else
               d = beta1 * d + dev;

            if( nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel )
            {
               scaledDev = devScale * d;
               if( scaledDev > 0.0 )
                  ci = num / scaledDev;
               else
                  ci = 0.0;

               if( nAp == startIdx - lookbackTotal + lookbackChannel + lookbackChannel )
               {
                  wt1Sum = ci / k2;
                  wt1 = ci;
               }
               else
               {
                  wt1Sum = beta2 * wt1Sum + ci;
                  wt1 = k2 * wt1Sum;
               }

               if( nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel + lookbackAverage )
               {
                  wtBuffer[wtBuffer_Idx] = wt1;
                  sumSignal = sumSignal + wt1;
                  CIRCBUF_NEXT(wtBuffer);
               }
            }
         }

         prevAp = ap;
         prevEsa = esa;
         nAp = nAp + 1;
         today = today + 1;
      }
   }
   else
   {
      today = startIdx - lookbackTotal;

      /* Warm-up. Runs through startIdx inclusive: the last pass is the one that
       * completes the signal window, so it leaves the first output in the state.
       */
      while( today <= startIdx )
      {
         ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;

         /* Stage 1: the exponential average of the typical price. */
         if( nAp < optInChannelPeriod )
         {
            sumEsa = sumEsa + ap;
            if( nAp == optInChannelPeriod - 1 )
               esa = sumEsa / optInChannelPeriod;
         }
         else
            esa = k1 * ap + beta1 * esa;

         /* Stage 2: the exponential average of the absolute distance, over what
          * stage 1 publishes. The counter is compared before it is subtracted,
          * never after: the Rust backend renders these as usize.
          */
         if( nAp >= lookbackChannel )
         {
            nDev = nAp - lookbackChannel;

            /* GUARD 1, the fixpoint test. With a constant input the exponential
             * step stops moving once k*|ap - esa| falls under half an ulp, and
             * esa then FREEZES up to (n1+1)/4 ulps away from the price. That
             * frozen residue is a real non-zero distance, so the naive form
             * divides it by its own exponential average and walks to
             * +/-1/0.015 = +/-66.67 -- an extreme reading produced by nothing
             * but rounding. When the pair has not moved, the average has reached
             * its fixpoint and the distance is exactly that residue, so the
             * numerator is taken as zero. The test is exact, so it is
             * independent of scale and period.
             *
             * Only once prevEsa is an average: on the bar that seeds esa it is
             * still the 0.0 placeholder, which a seed of exactly 0.0 equals.
             */
            num = ap - esa;
            if( nAp >= optInChannelPeriod && ap == prevAp && esa == prevEsa )
               num = 0.0;

            dev = fabs( num );

            if( nDev < optInChannelPeriod )
            {
               sumD = sumD + dev;
               if( nDev == optInChannelPeriod - 1 )
                  d = (sumD / optInChannelPeriod) / k1;
            }
            else
               d = beta1 * d + dev;

            /* Stage 3: the oscillator, then its own smoothing. */
            if( nDev >= lookbackChannel )
            {
               nCi = nDev - lookbackChannel;

               /* GUARD 2, the exact divisor. Test the PRODUCT the division uses,
                * not the deviation: 0.015*d underflows to zero while d is still
                * non-zero (#395). A zero divisor is 0/0 -- no distance against no
                * average distance -- so the oscillator reads its neutral 0.0
                * (#112), as tsi.c does.
                */
               scaledDev = devScale * d;
               if( scaledDev > 0.0 )
                  ci = num / scaledDev;
               else
                  ci = 0.0;

               if( nCi < optInAveragePeriod )
               {
                  sumCi = sumCi + ci;
                  if( nCi == optInAveragePeriod - 1 )
                  {
                     wt1 = sumCi / optInAveragePeriod;
                     wt1Sum = wt1 / k2;
                  }
               }
               else
               {
                  wt1Sum = beta2 * wt1Sum + ci;
                  wt1 = k2 * wt1Sum;
               }

               if( nCi >= lookbackAverage )
               {
                  wtBuffer[wtBuffer_Idx] = wt1;
                  sumSignal = sumSignal + wt1;
                  CIRCBUF_NEXT(wtBuffer);
               }
            }
         }

         prevAp = ap;
         prevEsa = esa;
         nAp = nAp + 1;
         today = today + 1;
      }
   }

   /* The first output. The warm-up's last pass stored this bar's WT1 into the
    * ring and added it to the running sum, so the average is ready here.
    */
   outWT1[0] = wt1;
   outWT2[0] = sumSignal / (double)optInSignalPeriod;
   outIdx = 1;

   if( optInSignalPeriod == 1 )
   {
      /* sma.c's copy at period 1. */
      while( today <= endIdx )
      {
         ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
         esa = k1 * ap + beta1 * esa;

         num = ap - esa;
         if( ap == prevAp && esa == prevEsa )
            num = 0.0;

         dev = fabs( num );

         d = beta1 * d + dev;

         scaledDev = devScale * d;
         if( scaledDev > 0.0 )
            ci = num / scaledDev;
         else
            ci = 0.0;

         wt1Sum = beta2 * wt1Sum + ci;
         wt1 = k2 * wt1Sum;

         outWT1[outIdx] = wt1;
         outWT2[outIdx] = wt1;
         outIdx = outIdx + 1;

         prevAp = ap;
         prevEsa = esa;
         today = today + 1;
      }
   }
   else
   {
      resumInterval = 4096;
      while( resumInterval < 32 * optInSignalPeriod )
         resumInterval <<= 1;
      runEndIdx = startIdx + resumInterval - 1;
      while( today <= endIdx )
      {
         if( runEndIdx > endIdx )
            runEndIdx = endIdx;
         while( today <= runEndIdx )
         {
            ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
            esa = k1 * ap + beta1 * esa;

            num = ap - esa;
            if( ap == prevAp && esa == prevEsa )
               num = 0.0;

            dev = fabs( num );

            d = beta1 * d + dev;

            scaledDev = devScale * d;
            if( scaledDev > 0.0 )
               ci = num / scaledDev;
            else
               ci = 0.0;

            wt1Sum = beta2 * wt1Sum + ci;
            wt1 = k2 * wt1Sum;

            /* sma.c's step. */
            sumSignal = sumSignal + (wt1 - wtBuffer[wtBuffer_Idx]);
            wtBuffer[wtBuffer_Idx] = wt1;
            outWT1[outIdx] = wt1;
            outWT2[outIdx] = sumSignal / (double)optInSignalPeriod;
            outIdx = outIdx + 1;
            CIRCBUF_NEXT(wtBuffer);

            prevAp = ap;
            prevEsa = esa;
            today = today + 1;
         }

         /* sma.c's re-sum of the previous window, in its order: the ring's
          * current slot holds the oldest value.
          */
         if( today <= endIdx )
         {
            t0 = wtBuffer[wtBuffer_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = wtBuffer_Idx + 1;
            while( j + 3 < optInSignalPeriod )
            {
               t1 += wtBuffer[j];
               t2 += wtBuffer[j + 1];
               t3 += wtBuffer[j + 2];
               t0 += wtBuffer[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod )
               t1 += wtBuffer[j];
            if( j + 1 < optInSignalPeriod )
               t2 += wtBuffer[j + 1];
            if( j + 2 < optInSignalPeriod )
               t3 += wtBuffer[j + 2];
            for( j = (optInSignalPeriod - wtBuffer_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < wtBuffer_Idx )
            {
               t0 += wtBuffer[j];
               t1 += wtBuffer[j + 1];
               t2 += wtBuffer[j + 2];
               t3 += wtBuffer[j + 3];
               j += 4;
            }
            if( j < wtBuffer_Idx )
               t0 += wtBuffer[j];
            if( j + 1 < wtBuffer_Idx )
               t1 += wtBuffer[j + 1];
            if( j + 2 < wtBuffer_Idx )
               t2 += wtBuffer[j + 2];
            for( j = wtBuffer_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sumSignal = (t0+t1)+(t2+t3);
            runEndIdx = today + resumInterval - 1;
         }
      }
   }

   CIRCBUF_DESTROY(wtBuffer);

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* A stream selects at period 1 rather than splitting the loop: the split
 * streams as two modes, which is slower per Update.
 */
/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode wavetrend_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInChannelPeriod,
   int optInAveragePeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outWT1[],
   double outWT2[])
{
   double k1, beta1, k2, beta2;
   double devScale, wt1Sum;
   double ap, esa, dev, d, ci, wt1;
   double prevAp, prevEsa, num, scaledDev;
   double sumEsa, sumD, sumCi, sumSignal, sum, tempReal;
   double t0, t1, t2, t3;
   int lookbackTotal, lookbackChannel, lookbackAverage;
   int today, outIdx, j;
   int resumInterval, barsUntilResum;
   int nAp, nDev, nCi;

   CIRCBUF_PROLOG(wtBuffer,double,32);

   lookbackTotal = wavetrend_lookback( optInChannelPeriod, optInAveragePeriod,
      optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( wtBuffer, double, optInSignalPeriod );

   lookbackChannel = ema_lookback( optInChannelPeriod );
   lookbackAverage = ema_lookback( optInAveragePeriod );

   beta1 = ((double)(optInChannelPeriod - 1)) / ((double)(optInChannelPeriod + 1));
   k1    = 1.0 - beta1;
   if( beta1 < 0.5 ) beta1 = 1.0 - k1;
   beta2 = ((double)(optInAveragePeriod - 1)) / ((double)(optInAveragePeriod + 1));
   k2    = 1.0 - beta2;
   devScale = 0.015 * k1;

   esa = 0.0;
   d = 0.0;
   ci = 0.0;
   wt1 = 0.0;
   wt1Sum = 0.0;
   sumEsa = 0.0;
   sumD = 0.0;
   sumCi = 0.0;
   sumSignal = 0.0;
   nAp = 0;

   prevAp = 0.0;
   prevEsa = 0.0;

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      today = 0;
      while( today <= startIdx )
      {
         ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;

         if( nAp == 0 )
            esa = ap;
         else
            esa = k1 * ap + beta1 * esa;

         if( nAp >= startIdx - lookbackTotal + lookbackChannel )
         {
            num = ap - esa;
            if( ap == prevAp && esa == prevEsa )
               num = 0.0;

            dev = fabs( num );

            if( nAp == startIdx - lookbackTotal + lookbackChannel )
               d = dev / k1;
            else
               d = beta1 * d + dev;

            if( nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel )
            {
               scaledDev = devScale * d;
               if( scaledDev > 0.0 )
                  ci = num / scaledDev;
               else
                  ci = 0.0;

               if( nAp == startIdx - lookbackTotal + lookbackChannel + lookbackChannel )
               {
                  wt1Sum = ci / k2;
                  wt1 = ci;
               }
               else
               {
                  wt1Sum = beta2 * wt1Sum + ci;
                  wt1 = k2 * wt1Sum;
               }

               if( nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel + lookbackAverage )
               {
                  wtBuffer[wtBuffer_Idx] = wt1;
                  sumSignal = sumSignal + wt1;
                  CIRCBUF_NEXT(wtBuffer);
               }
            }
         }

         prevAp = ap;
         prevEsa = esa;
         nAp = nAp + 1;
         today = today + 1;
      }
   }
   else
   {
      today = startIdx - lookbackTotal;

      while( today <= startIdx )
      {
         ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;

         if( nAp < optInChannelPeriod )
         {
            sumEsa = sumEsa + ap;
            if( nAp == optInChannelPeriod - 1 )
               esa = sumEsa / optInChannelPeriod;
         }
         else
            esa = k1 * ap + beta1 * esa;

         if( nAp >= lookbackChannel )
         {
            nDev = nAp - lookbackChannel;

            num = ap - esa;
            if( nAp >= optInChannelPeriod && ap == prevAp && esa == prevEsa )
               num = 0.0;

            dev = fabs( num );

            if( nDev < optInChannelPeriod )
            {
               sumD = sumD + dev;
               if( nDev == optInChannelPeriod - 1 )
                  d = (sumD / optInChannelPeriod) / k1;
            }
            else
               d = beta1 * d + dev;

            if( nDev >= lookbackChannel )
            {
               nCi = nDev - lookbackChannel;

               scaledDev = devScale * d;
               if( scaledDev > 0.0 )
                  ci = num / scaledDev;
               else
                  ci = 0.0;

               if( nCi < optInAveragePeriod )
               {
                  sumCi = sumCi + ci;
                  if( nCi == optInAveragePeriod - 1 )
                  {
                     wt1 = sumCi / optInAveragePeriod;
                     wt1Sum = wt1 / k2;
                  }
               }
               else
               {
                  wt1Sum = beta2 * wt1Sum + ci;
                  wt1 = k2 * wt1Sum;
               }

               if( nCi >= lookbackAverage )
               {
                  wtBuffer[wtBuffer_Idx] = wt1;
                  sumSignal = sumSignal + wt1;
                  CIRCBUF_NEXT(wtBuffer);
               }
            }
         }

         prevAp = ap;
         prevEsa = esa;
         nAp = nAp + 1;
         today = today + 1;
      }
   }

   outWT1[0] = wt1;
   outWT2[0] = sumSignal / (double)optInSignalPeriod;
   outIdx = 1;

   /* Stable zone. One bar past the first output every stage is past its seed,
    * at every reachable parameter triple: the shortest case, 2/1/1, arrives
    * with the deviation average and the oscillator smoothing both one bar
    * into their recursions. So nothing here branches on a counter, and the
    * stores always run -- which is what keeps the managed backends' peek
    * frames from carrying a seeded output local.
    */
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
         t0 = wtBuffer[wtBuffer_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = wtBuffer_Idx + 1;
         while( j + 3 < optInSignalPeriod )
         {
            t1 += wtBuffer[j];
            t2 += wtBuffer[j + 1];
            t3 += wtBuffer[j + 2];
            t0 += wtBuffer[j + 3];
            j += 4;
         }
         if( j < optInSignalPeriod )
            t1 += wtBuffer[j];
         if( j + 1 < optInSignalPeriod )
            t2 += wtBuffer[j + 1];
         if( j + 2 < optInSignalPeriod )
            t3 += wtBuffer[j + 2];
         for( j = (optInSignalPeriod - wtBuffer_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < wtBuffer_Idx )
         {
            t0 += wtBuffer[j];
            t1 += wtBuffer[j + 1];
            t2 += wtBuffer[j + 2];
            t3 += wtBuffer[j + 3];
            j += 4;
         }
         if( j < wtBuffer_Idx )
            t0 += wtBuffer[j];
         if( j + 1 < wtBuffer_Idx )
            t1 += wtBuffer[j + 1];
         if( j + 2 < wtBuffer_Idx )
            t2 += wtBuffer[j + 2];
         for( j = wtBuffer_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sumSignal = (t0+t1)+(t2+t3);
      }
      ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
      esa = k1 * ap + beta1 * esa;

      num = ap - esa;
      if( ap == prevAp && esa == prevEsa )
         num = 0.0;

      dev = fabs( num );

      d = beta1 * d + dev;

      scaledDev = devScale * d;
      if( scaledDev > 0.0 )
         ci = num / scaledDev;
      else
         ci = 0.0;

      wt1Sum = beta2 * wt1Sum + ci;
      wt1 = k2 * wt1Sum;

      sum = sumSignal + (wt1 - wtBuffer[wtBuffer_Idx]);
      sumSignal = sum;
      wtBuffer[wtBuffer_Idx] = wt1;
      outWT1[outIdx] = wt1;
      outWT2[outIdx] = (optInSignalPeriod == 1) ? wt1 : sum / (double)optInSignalPeriod;
      outIdx = outIdx + 1;
      CIRCBUF_NEXT(wtBuffer);

      prevAp = ap;
      prevEsa = esa;
      today = today + 1;
   }

   CIRCBUF_DESTROY(wtBuffer);

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
