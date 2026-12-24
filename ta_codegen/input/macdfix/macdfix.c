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
 *  071126 MF,CC  Inline the fixed-26/12 MACD lockstep pass (was a
 *                delegation to macd(...,0,0,...)); bit-exact, streamable.
 *  080926 MF,CC  Explicit no-smoothing signal at a signal period of 1.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *
 */

int macdfix_lookback(int optInSignalPeriod)
{
   /* The lookback is driven by the signal line output.
    *
    * (must also account for the initial data consume
    *  by the fix 26 period EMA).
    */
   return ema_lookback( 26 )
   + ema_lookback( optInSignalPeriod );
}

TA_RetCode macdfix(int startIdx, int endIdx,
   const double inReal[],
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outMACD[],
   double outMACDSignal[],
   double outMACDHist[])
{
   double prevFast, prevSlow, prevSignal, signalValue, macdValue, tempReal;
   double slowK, fastK, signalK;
   double slowBeta, fastBeta, signalBeta;
   int i, today, outIdx;
   int lookbackTotal, lookbackSignal;

   /* MACDFIX is the fixed 26/12 MACD: the fast/slow periods and their
    * smoothing factors are hardcoded (the general MACD selects these
    * exact values when its fast/slow period arguments are 0). Only the
    * signal period is caller-provided.
    *    Fix 12 -> fastK = 0.15
    *    Fix 26 -> slowK = 0.075
    */
   int optInFastPeriod = 12;
   int optInSlowPeriod = 26;
   fastK = 0.15;
   fastBeta = 1.0 - fastK;
   fastK = 1.0 - fastBeta;
   slowK = 0.075;
   slowBeta = 1.0 - slowK;
   slowK = 1.0 - slowBeta;

   /* A signal period of 1 disables signal-line smoothing: the signal IS the
    * MACD line and the histogram is exactly zero. The recursion, at a beta
    * of 0.0 and a k of 1.0, loses the sign of a -0.0 line value; the arm sits
    * on what is written, not on prevSignal, whose next step waits on it.
    */
   signalBeta = ((double)(optInSignalPeriod - 1)) / ((double)(optInSignalPeriod + 1));
   signalK = 1.0 - signalBeta;
   if( signalBeta < 0.5 ) signalBeta = 1.0 - signalK;
   lookbackSignal = ema_lookback( optInSignalPeriod );

   /* Move up the start index if there is not
    * enough initial data.
    */
   lookbackTotal =  lookbackSignal;
   lookbackTotal += ema_lookback( 26 ); /* fixed slow period */

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Everything is computed in a single lockstep pass: each bar
    * advances the fast and slow EMA (two independent recursions),
    * their difference is the MACD line, and each MACD-line value
    * is immediately fed into the signal EMA. No temporary buffers.
    *
    * The arithmetic order below is the bit-exactness contract
    * (do not reorder or fuse operations):
    *  - EMA recursion: k*x + beta*prev. Each pair must sum to
    *    exactly 1.0, or a flat input drifts off its level.
    *  - Each EMA's default seed is the sum of its first 'period'
    *    inputs, accumulated from 0.0 in input order, divided by
    *    the period. The fast and slow seed windows end on the
    *    same bar. The signal EMA's is formed the same way from the
    *    first 'signal period' MACD-line values.
    *
    * In-place (an output == inReal) is supported: outputs at
    * [outIdx] are written only after inReal[startIdx+outIdx] was
    * read.
    */

   /* The first-bar seed does not move with startIdx: both price EMA
    * start on inReal[0], the signal EMA on the first MACD-line value of
    * the call.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevFast = inReal[0];
      prevSlow = inReal[0];
      today = 1;
      while( today <= startIdx-lookbackSignal )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
      }
      macdValue = prevFast - prevSlow;
      prevSignal = macdValue;
   }
   else
   {
      /* Seed each price EMA with a simple average of its first
       * 'period' price bars. The fast window is the tail of the
       * slow window: consume the leading slow-only bars first,
       * then accumulate both over the shared bars.
       */
      today = startIdx-lookbackTotal;
      tempReal = 0.0;
      i = optInSlowPeriod - optInFastPeriod;
      while( i-- > 0 )
         tempReal += inReal[today++];

      prevFast = 0.0;
      i = optInFastPeriod;
      while( i-- > 0 )
      {
         prevFast += inReal[today];
         tempReal += inReal[today++];
      }
      prevSlow = tempReal / optInSlowPeriod;
      prevFast = prevFast / optInFastPeriod;

      /* Advance both EMA through their unstable period, up to the
       * first MACD-line bar.
       */
      while( today <= startIdx-lookbackSignal )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
      }
      macdValue = prevFast - prevSlow;

      /* Seed the signal EMA with a simple average of the first
       * 'signal period' MACD-line values, accumulated as they are
       * produced.
       */
      prevSignal = 0.0;
      prevSignal += macdValue;
      i = optInSignalPeriod-1;
      while( i-- > 0 )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
         macdValue = prevFast - prevSlow;
         prevSignal += macdValue;
      }
      prevSignal = prevSignal / optInSignalPeriod;
   }

   /* Advance everything in lockstep through the unstable period
    * of the signal EMA, up to the first output bar.
    */
   while( today <= startIdx )
   {
      tempReal = inReal[today++];
      prevFast = fastK * tempReal + fastBeta * prevFast;
      prevSlow = slowK * tempReal + slowBeta * prevSlow;
      macdValue = prevFast - prevSlow;
      prevSignal = signalK * macdValue + signalBeta * prevSignal;
   }

   /* Stable zone: keep advancing in lockstep and write the three
    * outputs.
    */
   signalValue = prevSignal;
   if( optInSignalPeriod == 1 )
      signalValue = macdValue;
   outMACD[0] = macdValue;
   outMACDSignal[0] = signalValue;
   outMACDHist[0] = macdValue - signalValue;
   outIdx = 1;
   while( today <= endIdx )
   {
      tempReal = inReal[today++];
      prevFast = fastK * tempReal + fastBeta * prevFast;
      prevSlow = slowK * tempReal + slowBeta * prevSlow;
      macdValue = prevFast - prevSlow;
      prevSignal = signalK * macdValue + signalBeta * prevSignal;
      signalValue = prevSignal;
      if( optInSignalPeriod == 1 )
         signalValue = macdValue;
      outMACD[outIdx] = macdValue;
      outMACDSignal[outIdx] = signalValue;
      outMACDHist[outIdx] = macdValue - signalValue;
      outIdx++;
   }

   /* All done! Indicate the output limits and return success. */
   *outBegIdx     = startIdx;
   *outNBElement  = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,GO} gc tests a select on every bar: a signal period of 1 has a loop of its own */
TA_RetCode macdfix_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInSignalPeriod,
   int *outBegIdx, int *outNBElement,
   double outMACD[],
   double outMACDSignal[],
   double outMACDHist[])
{
   double prevFast, prevSlow, prevSignal, macdValue, tempReal;
   double slowK, fastK, signalK;
   double slowBeta, fastBeta, signalBeta;
   int i, today, outIdx;
   int lookbackTotal, lookbackSignal;

   int optInFastPeriod = 12;
   int optInSlowPeriod = 26;
   fastK = 0.15;
   fastBeta = 1.0 - fastK;
   fastK = 1.0 - fastBeta;
   slowK = 0.075;
   slowBeta = 1.0 - slowK;
   slowK = 1.0 - slowBeta;

   signalBeta = ((double)(optInSignalPeriod - 1)) / ((double)(optInSignalPeriod + 1));
   signalK = 1.0 - signalBeta;
   if( signalBeta < 0.5 ) signalBeta = 1.0 - signalK;
   lookbackSignal = ema_lookback( optInSignalPeriod );

   lookbackTotal =  lookbackSignal;
   lookbackTotal += ema_lookback( 26 ); /* fixed slow period */

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      prevFast = inReal[0];
      prevSlow = inReal[0];
      today = 1;
      while( today <= startIdx-lookbackSignal )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
      }
      macdValue = prevFast - prevSlow;
      prevSignal = macdValue;
   }
   else
   {
      today = startIdx-lookbackTotal;
      tempReal = 0.0;
      i = optInSlowPeriod - optInFastPeriod;
      while( i-- > 0 )
         tempReal += inReal[today++];

      prevFast = 0.0;
      i = optInFastPeriod;
      while( i-- > 0 )
      {
         prevFast += inReal[today];
         tempReal += inReal[today++];
      }
      prevSlow = tempReal / optInSlowPeriod;
      prevFast = prevFast / optInFastPeriod;

      while( today <= startIdx-lookbackSignal )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
      }
      macdValue = prevFast - prevSlow;

      prevSignal = 0.0;
      prevSignal += macdValue;
      i = optInSignalPeriod-1;
      while( i-- > 0 )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
         macdValue = prevFast - prevSlow;
         prevSignal += macdValue;
      }
      prevSignal = prevSignal / optInSignalPeriod;
   }

   while( today <= startIdx )
   {
      tempReal = inReal[today++];
      prevFast = fastK * tempReal + fastBeta * prevFast;
      prevSlow = slowK * tempReal + slowBeta * prevSlow;
      macdValue = prevFast - prevSlow;
      prevSignal = signalK * macdValue + signalBeta * prevSignal;
   }

   outMACD[0] = macdValue;
   if( optInSignalPeriod == 1 )
      prevSignal = macdValue;
   outMACDSignal[0] = prevSignal;
   outMACDHist[0] = macdValue - prevSignal;
   outIdx = 1;
   if( optInSignalPeriod == 1 )
   {
      while( today <= endIdx )
      {
         tempReal = inReal[today++];
         prevFast = fastK * tempReal + fastBeta * prevFast;
         prevSlow = slowK * tempReal + slowBeta * prevSlow;
         macdValue = prevFast - prevSlow;
         outMACD[outIdx] = macdValue;
         outMACDSignal[outIdx] = macdValue;
         outMACDHist[outIdx] = macdValue - macdValue;
         outIdx++;
      }
   }
   while( today <= endIdx )
   {
      tempReal = inReal[today++];
      prevFast = fastK * tempReal + fastBeta * prevFast;
      prevSlow = slowK * tempReal + slowBeta * prevSlow;
      macdValue = prevFast - prevSlow;
      prevSignal = signalK * macdValue + signalBeta * prevSignal;
      outMACD[outIdx] = macdValue;
      outMACDSignal[outIdx] = prevSignal;
      outMACDHist[outIdx] = macdValue - prevSignal;
      outIdx++;
   }

   *outBegIdx     = startIdx;
   *outNBElement  = outIdx;

   return TA_SUCCESS;
}
