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
 *  082026 MF,CC  Initial version (#238).
 *  082326 MF,CC  Fix #253. Test the smoothed range exactly instead of against
 *                the fixed TA_IS_ZERO band, which zeroed the oscillator for
 *                any instrument quoted small enough to fall under it.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  0 once the denominator decays below the smallest normal double
 *                (#633).
 *  122926 MF,CC  Block-scan the batch window extremes past the warm-up, except
 *                where smi_ALT1 keeps the rescan.
 *
 */

int smi_lookback(int optInTimePeriod, int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod)
{
   /* One high/low window, then the three EMA warm-ups the pipeline stacks on
    * top of it: slow smooths the raw momentum, fast smooths that, and signal
    * smooths the finished SMI line. Every term is exactly the lookback of the
    * function it comes from, so none of them is restated here -- which is also
    * what makes SMI inherit TA_FUNC_UNST_EMA from its callee.
    */
   return (optInTimePeriod - 1)
   + ema_lookback( optInSlowPeriod )
   + ema_lookback( optInFastPeriod )
   + ema_lookback( optInSignalPeriod );
}

TA_RetCode smi(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int optInFastPeriod,
   int optInSlowPeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outSMI[],
   double outSMISignal[])
{
   CIRCBUF_PROLOG(sufHighest,double,30);
   CIRCBUF_PROLOG(preHighest,double,30);
   CIRCBUF_PROLOG(sufLowest,double,30);
   CIRCBUF_PROLOG(preLowest,double,30);
   double kSlow, kFast, kSignal;
   double betaSlow, betaFast, betaSignal;
   double highest, lowest, tmp;
   double emaSlowNum, emaFastNum, emaSlowDen, emaFastDen;
   double sumSlowNum, sumSlowDen, sumFastNum, sumFastDen, sumSignal;
   double num, den, halfDen, smiValue, prevSignal;
   int lookbackTotal, lookbackSlow, lookbackFast;
   int today, trailingIdx, highestIdx, lowestIdx, i, outIdx;
   int nBar, nFast, nSignal;
   int blockStart, blockNext, nAvail, m;

   lookbackTotal = smi_lookback( optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   *outBegIdx = startIdx;

   /* Blau's pipeline in one pass. A composed form is not available: the
    * streaming producer model carries exactly one intermediate series
    * and SMI has two, the numerator and the denominator, which must be smoothed
    * separately before they are divided.
    *
    * Each of the three stages seeds the way ema.c does -- by default a simple
    * average of that stage's first 'period' inputs -- so the result
    * agrees, to rounding, with TA_MAX + TA_MIN then four TA_EMA calls. The stage
    * boundaries below are the callee LOOKBACKS, not (period-1), so that a warm
    * TA_SetUnstablePeriod(TA_FUNC_UNST_EMA) folds in: each stage then seeds
    * from the values its predecessor would have published, exactly as the
    * composed form does. The seed sums accumulate from 0.0 in production
    * order; do not reorder or fuse them (0.0+x is not x for x=-0.0).
    */
   betaSlow = ((double)(optInSlowPeriod - 1)) / ((double)(optInSlowPeriod + 1));
   kSlow   = 1.0 - betaSlow;
   if( betaSlow < 0.5 ) betaSlow = 1.0 - kSlow;
   betaFast = ((double)(optInFastPeriod - 1)) / ((double)(optInFastPeriod + 1));
   kFast   = 1.0 - betaFast;
   if( betaFast < 0.5 ) betaFast = 1.0 - kFast;
   betaSignal = ((double)(optInSignalPeriod - 1)) / ((double)(optInSignalPeriod + 1));
   kSignal = 1.0 - betaSignal;
   if( betaSignal < 0.5 ) betaSignal = 1.0 - kSignal;

   lookbackSlow = ema_lookback( optInSlowPeriod );
   lookbackFast = ema_lookback( optInFastPeriod );

   emaSlowNum = 0.0;
   emaSlowDen = 0.0;
   emaFastNum = 0.0;
   emaFastDen = 0.0;
   prevSignal = 0.0;
   smiValue   = 0.0;
   sumSlowNum = 0.0;
   sumSlowDen = 0.0;
   sumFastNum = 0.0;
   sumFastDen = 0.0;
   sumSignal  = 0.0;

   highest    = 0.0;
   lowest     = 0.0;
   highestIdx = -1;
   lowestIdx  = -1;

   /* The first-bar seed does not move with startIdx: the slow EMA starts on
    * the first full window, each later stage on its feeder's value where the
    * default seeds it.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      today       = optInTimePeriod - 1;
      nBar        = 0;
      while( today <= startIdx )
      {
         /* Set the lowest low */
         tmp = inLow[today];
         if( lowestIdx < trailingIdx )
         {
            lowestIdx = trailingIdx;
            lowest = inLow[lowestIdx];
            i = lowestIdx;
            while( ++i<=today )
            {
               tmp = inLow[i];
               if( tmp < lowest )
               {
                  lowestIdx = i;
                  lowest = tmp;
               }
            }
         }
         else if( tmp <= lowest )
         {
            lowestIdx = today;
            lowest = tmp;
         }

         /* Set the highest high */
         tmp = inHigh[today];
         if( highestIdx < trailingIdx )
         {
            highestIdx = trailingIdx;
            highest = inHigh[highestIdx];
            i = highestIdx;
            while( ++i<=today )
            {
               tmp = inHigh[i];
               if( tmp > highest )
               {
                  highestIdx = i;
                  highest = tmp;
               }
            }
         }
         else if( tmp >= highest )
         {
            highestIdx = today;
            highest = tmp;
         }

         den = highest - lowest;
         num = inClose[today] - ((highest + lowest) * 0.5);

         if( nBar == 0 )
         {
            emaSlowNum = num;
            emaSlowDen = den;
         }
         else
         {
            emaSlowNum = kSlow * num + betaSlow * emaSlowNum;
            emaSlowDen = kSlow * den + betaSlow * emaSlowDen;
         }

         if( nBar >= startIdx - lookbackTotal + lookbackSlow )
         {
            if( nBar == startIdx - lookbackTotal + lookbackSlow )
            {
               emaFastNum = emaSlowNum;
               emaFastDen = emaSlowDen;
            }
            else
            {
               emaFastNum = kFast * emaSlowNum + betaFast * emaFastNum;
               emaFastDen = kFast * emaSlowDen + betaFast * emaFastDen;
            }
         }

         if( nBar >= startIdx - lookbackTotal + lookbackSlow + lookbackFast )
         {
            halfDen = 0.5 * emaFastDen;
            if( halfDen >= 2.2250738585072014e-308 )
               smiValue = (100.0 * emaFastNum) / halfDen;
            else
               smiValue = 0.0;

            if( nBar == startIdx - lookbackTotal + lookbackSlow + lookbackFast )
               prevSignal = smiValue;
            else
               prevSignal = kSignal * smiValue + betaSignal * prevSignal;
         }

         nBar = nBar + 1;
         trailingIdx = trailingIdx + 1;
         today = today + 1;
      }
   }
   else
   {
      /* The first bar carrying a full high/low window. */
      trailingIdx = startIdx - lookbackTotal;
      today       = trailingIdx + (optInTimePeriod - 1);
      nBar        = 0;

      /* Warm-up. Runs through startIdx inclusive: the last pass here is the one
       * that completes the signal seed, so it produces the first output pair.
       */
      while( today <= startIdx )
      {
         /* Set the lowest low */
         tmp = inLow[today];
         if( lowestIdx < trailingIdx )
         {
            lowestIdx = trailingIdx;
            lowest = inLow[lowestIdx];
            i = lowestIdx;
            while( ++i<=today )
            {
               tmp = inLow[i];
               if( tmp < lowest )
               {
                  lowestIdx = i;
                  lowest = tmp;
               }
            }
         }
         else if( tmp <= lowest )
         {
            lowestIdx = today;
            lowest = tmp;
         }

         /* Set the highest high */
         tmp = inHigh[today];
         if( highestIdx < trailingIdx )
         {
            highestIdx = trailingIdx;
            highest = inHigh[highestIdx];
            i = highestIdx;
            while( ++i<=today )
            {
               tmp = inHigh[i];
               if( tmp > highest )
               {
                  highestIdx = i;
                  highest = tmp;
               }
            }
         }
         else if( tmp >= highest )
         {
            highestIdx = today;
            highest = tmp;
         }

         den = highest - lowest;
         num = inClose[today] - ((highest + lowest) * 0.5);

         /* Stage 1: the slow EMA, over the raw momentum. */
         if( nBar < optInSlowPeriod )
         {
            sumSlowNum = sumSlowNum + num;
            sumSlowDen = sumSlowDen + den;
            if( nBar == optInSlowPeriod - 1 )
            {
               emaSlowNum = sumSlowNum / optInSlowPeriod;
               emaSlowDen = sumSlowDen / optInSlowPeriod;
            }
         }
         else
         {
            emaSlowNum = kSlow * num + betaSlow * emaSlowNum;
            emaSlowDen = kSlow * den + betaSlow * emaSlowDen;
         }

         /* Stage 2: the fast EMA, over what stage 1 publishes.
          *
          * The stage counters are compared BEFORE they are subtracted, never
          * after. Writing this as `nFast = nBar - lookbackSlow; if( nFast >= 0 )`
          * is correct in C, where the counters are signed, and broken everywhere
          * else: the Rust backend renders them as `usize`, so the subtraction
          * underflows for the first lookbackSlow bars -- a panic in a debug build
          * and a wrap in release. It would also be invisible to the cross-language
          * gate, which runs release servers at unstable period 0, where the branch
          * the wrap wrongly takes happens to be a no-op because both accumulators
          * are still 0.0. */
         if( nBar >= lookbackSlow )
         {
            nFast = nBar - lookbackSlow;
            if( nFast < optInFastPeriod )
            {
               sumFastNum = sumFastNum + emaSlowNum;
               sumFastDen = sumFastDen + emaSlowDen;
               if( nFast == optInFastPeriod - 1 )
               {
                  emaFastNum = sumFastNum / optInFastPeriod;
                  emaFastDen = sumFastDen / optInFastPeriod;
               }
            }
            else
            {
               emaFastNum = kFast * emaSlowNum + betaFast * emaFastNum;
               emaFastDen = kFast * emaSlowDen + betaFast * emaFastDen;
            }
         }

         /* Stage 3: the SMI line, then the signal EMA over it. */
         if( nBar >= lookbackSlow + lookbackFast )
         {
            nSignal = (nBar - lookbackSlow) - lookbackFast;
            halfDen = 0.5 * emaFastDen;
            if( halfDen >= 2.2250738585072014e-308 )
               smiValue = (100.0 * emaFastNum) / halfDen;
            else
               smiValue = 0.0;

            if( nSignal < optInSignalPeriod )
            {
               sumSignal = sumSignal + smiValue;
               if( nSignal == optInSignalPeriod - 1 )
                  prevSignal = sumSignal / optInSignalPeriod;
            }
            else
               prevSignal = kSignal * smiValue + betaSignal * prevSignal;
         }

         nBar = nBar + 1;
         trailingIdx = trailingIdx + 1;
         today = today + 1;
      }
   }

   outSMI[0] = smiValue;
   outSMISignal[0] = prevSignal;
   outIdx = 1;

   /* Stable zone. Every stage is a pure recursion from here on, and the
    * window extremes come from the Van Herk / Gil-Werman block scan: a fixed
    * number of comparisons per bar at any period.
    */
   if( today <= endIdx )
   {
      CIRCBUF_INIT( sufHighest, double, optInTimePeriod );
      CIRCBUF_INIT( preHighest, double, optInTimePeriod );
      CIRCBUF_INIT( sufLowest, double, optInTimePeriod );
      CIRCBUF_INIT( preLowest, double, optInTimePeriod );

      blockStart = today - (optInTimePeriod - 1);
      while( today <= endIdx )
      {
         /* Suffix extrema of the block [blockStart, today]. */
         i = today;
         highest = inHigh[i];
         lowest = inLow[i];
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         TA_UNROLL(4)
         while( i > blockStart )
         {
            i--;
            tmp = inHigh[i];
            if( tmp > highest )
            {
               highest = tmp;
            }
            tmp = inLow[i];
            if( tmp < lowest )
            {
               lowest = tmp;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }

         /* Prefix extrema of the next block, stored one slot up: slot 0
          * repeats the suffix so that bar 'today' runs the same combine.
          */
         blockNext = blockStart + optInTimePeriod;
         nAvail = endIdx + 1 - blockNext;
         if( nAvail > optInTimePeriod - 1 )
         {
            nAvail = optInTimePeriod - 1;
         }
         preHighest[0] = sufHighest[0];
         preLowest[0] = sufLowest[0];
         if( nAvail > 0 )
         {
            i = 1;
            highest = inHigh[blockNext];
            lowest = inLow[blockNext];
            preHighest[1] = highest;
            preLowest[1] = lowest;
            TA_UNROLL(4)
            while( i < nAvail )
            {
               tmp = inHigh[blockNext + i];
               if( tmp > highest )
               {
                  highest = tmp;
               }
               tmp = inLow[blockNext + i];
               if( tmp < lowest )
               {
                  lowest = tmp;
               }
               preHighest[i + 1] = highest;
               preLowest[i + 1] = lowest;
               i++;
            }
         }

         m = 0;
         while( m <= nAvail )
         {
            highest = sufHighest[m];
            if( preHighest[m] > highest )
            {
               highest = preHighest[m];
            }
            lowest = sufLowest[m];
            if( preLowest[m] < lowest )
            {
               lowest = preLowest[m];
            }

            den = highest - lowest;
            num = inClose[today + m] - ((highest + lowest) * 0.5);

            emaSlowNum = kSlow * num + betaSlow * emaSlowNum;
            emaSlowDen = kSlow * den + betaSlow * emaSlowDen;
            emaFastNum = kFast * emaSlowNum + betaFast * emaFastNum;
            emaFastDen = kFast * emaSlowDen + betaFast * emaFastDen;

            /* A denominator of zero means every range that reached it was zero, and
             * so is num: 0/0, reported as the neutral 0.0 by the CCI (#7) and IMI
             * (#112) convention. The test is against the smallest normal double, not
             * a band: the range carries the quote unit, and TA_IS_ZERO zeroes the
             * oscillator for any instrument quoted below it (issue #253). Not
             * against 0 either: in a flat run both EMAs only decay, and on their
             * subnormal floor the quotient is rounding noise, up to +/-200.
             */
            halfDen = 0.5 * emaFastDen;
            if( halfDen >= 2.2250738585072014e-308 )
               smiValue = (100.0 * emaFastNum) / halfDen;
            else
               smiValue = 0.0;

            prevSignal = kSignal * smiValue + betaSignal * prevSignal;

            outSMI[outIdx] = smiValue;
            outSMISignal[outIdx] = prevSignal;
            outIdx = outIdx + 1;
            m++;
         }
         blockStart = blockNext;
         today = blockNext + optInTimePeriod - 1;
      }

      CIRCBUF_DESTROY(sufHighest);
      CIRCBUF_DESTROY(preHighest);
      CIRCBUF_DESTROY(sufLowest);
      CIRCBUF_DESTROY(preLowest);
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} the block scan cannot be a per-bar automaton */
/* PRAGMA TA_ALT={BATCH,GO} gc keeps the block scan slower than the rescan */
/* PRAGMA TA_ALT={BATCH,TS} V8 gains nothing from the block scan */
/* PRAGMA TA_ALT={BATCH,JAVA} the warm-up rescan has no bit key */
/* PRAGMA TA_ALT={BATCH,CSHARP} RyuJIT is slower with it at the default period */
/* PRAGMA TA_ALT={BATCH,WASM} on x86-64 V8 makes the block scan's picks branches */
TA_RetCode smi_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int optInFastPeriod,
   int optInSlowPeriod,
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outSMI[],
   double outSMISignal[])
{
   double kSlow, kFast, kSignal;
   double betaSlow, betaFast, betaSignal;
   double highest, lowest, tmp;
   /* Declared Num, Num, Den, Den: the stream state keeps this order, and with
    * each stage's pair adjacent gcc 13 packs the steps two by two and then
    * reads 16 bytes across two of its own stores, which cannot be forwarded.
    */
   double emaSlowNum, emaFastNum, emaSlowDen, emaFastDen;
   double sumSlowNum, sumSlowDen, sumFastNum, sumFastDen, sumSignal;
   double num, den, halfDen, smiValue, prevSignal;
   int lookbackTotal, lookbackSlow, lookbackFast;
   int today, trailingIdx, highestIdx, lowestIdx, i, outIdx;
   int nBar, nFast, nSignal;

   lookbackTotal = smi_lookback( optInTimePeriod, optInFastPeriod, optInSlowPeriod, optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   *outBegIdx = startIdx;

   /* Blau's pipeline in one pass. A composed form is not available: the
    * streaming producer model carries exactly one intermediate series
    * and SMI has two, the numerator and the denominator, which must be smoothed
    * separately before they are divided.
    *
    * Each of the three stages seeds the way ema.c does -- by default a simple
    * average of that stage's first 'period' inputs -- so the result
    * agrees, to rounding, with TA_MAX + TA_MIN then four TA_EMA calls. The stage
    * boundaries below are the callee LOOKBACKS, not (period-1), so that a warm
    * TA_SetUnstablePeriod(TA_FUNC_UNST_EMA) folds in: each stage then seeds
    * from the values its predecessor would have published, exactly as the
    * composed form does. The seed sums accumulate from 0.0 in production
    * order; do not reorder or fuse them (0.0+x is not x for x=-0.0).
    */
   betaSlow = ((double)(optInSlowPeriod - 1)) / ((double)(optInSlowPeriod + 1));
   kSlow   = 1.0 - betaSlow;
   if( betaSlow < 0.5 ) betaSlow = 1.0 - kSlow;
   betaFast = ((double)(optInFastPeriod - 1)) / ((double)(optInFastPeriod + 1));
   kFast   = 1.0 - betaFast;
   if( betaFast < 0.5 ) betaFast = 1.0 - kFast;
   betaSignal = ((double)(optInSignalPeriod - 1)) / ((double)(optInSignalPeriod + 1));
   kSignal = 1.0 - betaSignal;
   if( betaSignal < 0.5 ) betaSignal = 1.0 - kSignal;

   lookbackSlow = ema_lookback( optInSlowPeriod );
   lookbackFast = ema_lookback( optInFastPeriod );

   emaSlowNum = 0.0;
   emaSlowDen = 0.0;
   emaFastNum = 0.0;
   emaFastDen = 0.0;
   prevSignal = 0.0;
   smiValue   = 0.0;
   sumSlowNum = 0.0;
   sumSlowDen = 0.0;
   sumFastNum = 0.0;
   sumFastDen = 0.0;
   sumSignal  = 0.0;

   highest    = 0.0;
   lowest     = 0.0;
   highestIdx = -1;
   lowestIdx  = -1;

   /* The first-bar seed does not move with startIdx: the slow EMA starts on
    * the first full window, each later stage on its feeder's value where the
    * default seeds it.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      trailingIdx = 0;
      today       = optInTimePeriod - 1;
      nBar        = 0;
      while( today <= startIdx )
      {
         /* Set the lowest low */
         tmp = inLow[today];
         if( lowestIdx < trailingIdx )
         {
            lowestIdx = trailingIdx;
            lowest = inLow[lowestIdx];
            i = lowestIdx;
            while( ++i<=today )
            {
               tmp = inLow[i];
               if( tmp < lowest )
               {
                  lowestIdx = i;
                  lowest = tmp;
               }
            }
         }
         else if( tmp <= lowest )
         {
            lowestIdx = today;
            lowest = tmp;
         }

         /* Set the highest high */
         tmp = inHigh[today];
         if( highestIdx < trailingIdx )
         {
            highestIdx = trailingIdx;
            highest = inHigh[highestIdx];
            i = highestIdx;
            while( ++i<=today )
            {
               tmp = inHigh[i];
               if( tmp > highest )
               {
                  highestIdx = i;
                  highest = tmp;
               }
            }
         }
         else if( tmp >= highest )
         {
            highestIdx = today;
            highest = tmp;
         }

         den = highest - lowest;
         num = inClose[today] - ((highest + lowest) * 0.5);

         if( nBar == 0 )
         {
            emaSlowNum = num;
            emaSlowDen = den;
         }
         else
         {
            emaSlowNum = kSlow * num + betaSlow * emaSlowNum;
            emaSlowDen = kSlow * den + betaSlow * emaSlowDen;
         }

         if( nBar >= startIdx - lookbackTotal + lookbackSlow )
         {
            if( nBar == startIdx - lookbackTotal + lookbackSlow )
            {
               emaFastNum = emaSlowNum;
               emaFastDen = emaSlowDen;
            }
            else
            {
               emaFastNum = kFast * emaSlowNum + betaFast * emaFastNum;
               emaFastDen = kFast * emaSlowDen + betaFast * emaFastDen;
            }
         }

         if( nBar >= startIdx - lookbackTotal + lookbackSlow + lookbackFast )
         {
            halfDen = 0.5 * emaFastDen;
            if( halfDen >= 2.2250738585072014e-308 )
               smiValue = (100.0 * emaFastNum) / halfDen;
            else
               smiValue = 0.0;

            if( nBar == startIdx - lookbackTotal + lookbackSlow + lookbackFast )
               prevSignal = smiValue;
            else
               prevSignal = kSignal * smiValue + betaSignal * prevSignal;
         }

         nBar = nBar + 1;
         trailingIdx = trailingIdx + 1;
         today = today + 1;
      }
   }
   else
   {
      /* The first bar carrying a full high/low window. */
      trailingIdx = startIdx - lookbackTotal;
      today       = trailingIdx + (optInTimePeriod - 1);
      nBar        = 0;

      /* Warm-up. Runs through startIdx inclusive: the last pass here is the one
       * that completes the signal seed, so it produces the first output pair.
       */
      while( today <= startIdx )
      {
         /* Set the lowest low */
         tmp = inLow[today];
         if( lowestIdx < trailingIdx )
         {
            lowestIdx = trailingIdx;
            lowest = inLow[lowestIdx];
            i = lowestIdx;
            while( ++i<=today )
            {
               tmp = inLow[i];
               if( tmp < lowest )
               {
                  lowestIdx = i;
                  lowest = tmp;
               }
            }
         }
         else if( tmp <= lowest )
         {
            lowestIdx = today;
            lowest = tmp;
         }

         /* Set the highest high */
         tmp = inHigh[today];
         if( highestIdx < trailingIdx )
         {
            highestIdx = trailingIdx;
            highest = inHigh[highestIdx];
            i = highestIdx;
            while( ++i<=today )
            {
               tmp = inHigh[i];
               if( tmp > highest )
               {
                  highestIdx = i;
                  highest = tmp;
               }
            }
         }
         else if( tmp >= highest )
         {
            highestIdx = today;
            highest = tmp;
         }

         den = highest - lowest;
         num = inClose[today] - ((highest + lowest) * 0.5);

         /* Stage 1: the slow EMA, over the raw momentum. */
         if( nBar < optInSlowPeriod )
         {
            sumSlowNum = sumSlowNum + num;
            sumSlowDen = sumSlowDen + den;
            if( nBar == optInSlowPeriod - 1 )
            {
               emaSlowNum = sumSlowNum / optInSlowPeriod;
               emaSlowDen = sumSlowDen / optInSlowPeriod;
            }
         }
         else
         {
            emaSlowNum = kSlow * num + betaSlow * emaSlowNum;
            emaSlowDen = kSlow * den + betaSlow * emaSlowDen;
         }

         /* Stage 2: the fast EMA, over what stage 1 publishes.
          *
          * The stage counters are compared BEFORE they are subtracted, never
          * after. Writing this as `nFast = nBar - lookbackSlow; if( nFast >= 0 )`
          * is correct in C, where the counters are signed, and broken everywhere
          * else: the Rust backend renders them as `usize`, so the subtraction
          * underflows for the first lookbackSlow bars -- a panic in a debug build
          * and a wrap in release. It would also be invisible to the cross-language
          * gate, which runs release servers at unstable period 0, where the branch
          * the wrap wrongly takes happens to be a no-op because both accumulators
          * are still 0.0. */
         if( nBar >= lookbackSlow )
         {
            nFast = nBar - lookbackSlow;
            if( nFast < optInFastPeriod )
            {
               sumFastNum = sumFastNum + emaSlowNum;
               sumFastDen = sumFastDen + emaSlowDen;
               if( nFast == optInFastPeriod - 1 )
               {
                  emaFastNum = sumFastNum / optInFastPeriod;
                  emaFastDen = sumFastDen / optInFastPeriod;
               }
            }
            else
            {
               emaFastNum = kFast * emaSlowNum + betaFast * emaFastNum;
               emaFastDen = kFast * emaSlowDen + betaFast * emaFastDen;
            }
         }

         /* Stage 3: the SMI line, then the signal EMA over it. */
         if( nBar >= lookbackSlow + lookbackFast )
         {
            nSignal = (nBar - lookbackSlow) - lookbackFast;
            halfDen = 0.5 * emaFastDen;
            if( halfDen >= 2.2250738585072014e-308 )
               smiValue = (100.0 * emaFastNum) / halfDen;
            else
               smiValue = 0.0;

            if( nSignal < optInSignalPeriod )
            {
               sumSignal = sumSignal + smiValue;
               if( nSignal == optInSignalPeriod - 1 )
                  prevSignal = sumSignal / optInSignalPeriod;
            }
            else
               prevSignal = kSignal * smiValue + betaSignal * prevSignal;
         }

         nBar = nBar + 1;
         trailingIdx = trailingIdx + 1;
         today = today + 1;
      }
   }

   outSMI[0] = smiValue;
   outSMISignal[0] = prevSignal;
   outIdx = 1;

   /* Stable zone. Every stage is a pure recursion from here on. */
   while( today <= endIdx )
   {
      /* Set the lowest low */
      tmp = inLow[today];
      if( lowestIdx < trailingIdx )
      {
         lowestIdx = trailingIdx;
         lowest = inLow[lowestIdx];
         i = lowestIdx;
         while( ++i<=today )
         {
            tmp = inLow[i];
            if( tmp < lowest )
            {
               lowestIdx = i;
               lowest = tmp;
            }
         }
      }
      else if( tmp <= lowest )
      {
         lowestIdx = today;
         lowest = tmp;
      }

      /* Set the highest high */
      tmp = inHigh[today];
      if( highestIdx < trailingIdx )
      {
         highestIdx = trailingIdx;
         highest = inHigh[highestIdx];
         i = highestIdx;
         while( ++i<=today )
         {
            tmp = inHigh[i];
            if( tmp > highest )
            {
               highestIdx = i;
               highest = tmp;
            }
         }
      }
      else if( tmp >= highest )
      {
         highestIdx = today;
         highest = tmp;
      }

      den = highest - lowest;
      num = inClose[today] - ((highest + lowest) * 0.5);

      emaSlowNum = kSlow * num + betaSlow * emaSlowNum;
      emaSlowDen = kSlow * den + betaSlow * emaSlowDen;
      emaFastNum = kFast * emaSlowNum + betaFast * emaFastNum;
      emaFastDen = kFast * emaSlowDen + betaFast * emaFastDen;

      /* A denominator of zero means every range that reached it was zero, and
       * so is num: 0/0, reported as the neutral 0.0 by the CCI (#7) and IMI
       * (#112) convention. The test is against the smallest normal double, not
       * a band: the range carries the quote unit, and TA_IS_ZERO zeroes the
       * oscillator for any instrument quoted below it (issue #253). Not
       * against 0 either: in a flat run both EMAs only decay, and on their
       * subnormal floor the quotient is rounding noise, up to +/-200.
       */
      halfDen = 0.5 * emaFastDen;
      if( halfDen >= 2.2250738585072014e-308 )
         smiValue = (100.0 * emaFastNum) / halfDen;
      else
         smiValue = 0.0;

      prevSignal = kSignal * smiValue + betaSignal * prevSignal;

      outSMI[outIdx] = smiValue;
      outSMISignal[outIdx] = prevSignal;
      outIdx = outIdx + 1;
      trailingIdx = trailingIdx + 1;
      today = today + 1;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
