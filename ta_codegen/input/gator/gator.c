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
 *  110726 MF,CC  First version (issue #583).
 *  122326 MF,CC  The four RMA advance in one pass, without scratch arrays.
 */

int gator_display_shift(int optInJawPeriod, int optInJawShift,
   int optInTeethPeriod, int optInTeethShift,
   int optInLipsPeriod, int optInLipsShift,
   int outputIdx)
{
   if( outputIdx == 0 )
      return optInJawShift < optInTeethShift ? optInJawShift : optInTeethShift;
   return optInTeethShift < optInLipsShift ? optInTeethShift : optInLipsShift;
}

int gator_lookback(int optInJawPeriod, int optInJawShift,
   int optInTeethPeriod, int optInTeethShift,
   int optInLipsPeriod, int optInLipsShift)
{
   int backJaw, backTeethUpper, backTeethLower, backLips;
   int lookback, legLookback;

   /* Each histogram pairs its two lines as a chart draws them: the line drawn
    * further ahead is read back by the difference of the two shifts. Each term
    * is that leg's rma_lookback plus its read-back, so every leg inherits
    * TA_FUNC_UNST_RMA.
    */
   backJaw = 0;
   backTeethUpper = 0;
   if( optInJawShift > optInTeethShift )
      backJaw = optInJawShift - optInTeethShift;
   else
      backTeethUpper = optInTeethShift - optInJawShift;

   backTeethLower = 0;
   backLips = 0;
   if( optInTeethShift > optInLipsShift )
      backTeethLower = optInTeethShift - optInLipsShift;
   else
      backLips = optInLipsShift - optInTeethShift;

   lookback = rma_lookback( optInJawPeriod ) + backJaw;

   legLookback = rma_lookback( optInTeethPeriod ) + backTeethUpper;
   if( legLookback > lookback )
      lookback = legLookback;

   legLookback = rma_lookback( optInTeethPeriod ) + backTeethLower;
   if( legLookback > lookback )
      lookback = legLookback;

   legLookback = rma_lookback( optInLipsPeriod ) + backLips;
   if( legLookback > lookback )
      lookback = legLookback;

   return lookback;
}

TA_RetCode gator(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInJawPeriod,
   int optInJawShift,
   int optInTeethPeriod,
   int optInTeethShift,
   int optInLipsPeriod,
   int optInLipsShift,
   int *outBegIdx, int *outNBElement,
   double outUpper[],
   double outLower[])
{
   int today, i, outIdx;
   int lookbackTotal;
   int backUpper, backLower, lateUpperIdx, lateLowerIdx;
   int lateUpperPeriod, nowUpperPeriod, lateLowerPeriod, nowLowerPeriod;
   double medianPrice, periodTotal;
   double lateUpper, lateUpperAlpha, lateUpperBeta;
   double nowUpper, nowUpperAlpha, nowUpperBeta;
   double lateLower, lateLowerAlpha, lateLowerBeta;
   double nowLower, nowLowerAlpha, nowLowerBeta;
   double spread, negSpread;

   lookbackTotal = gator_lookback( optInJawPeriod, optInJawShift,
      optInTeethPeriod, optInTeethShift,
      optInLipsPeriod, optInLipsShift );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Return before touching anything, so that an input which stops short of
    * endIdx is never read past its end.
    */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* In each histogram one line is read back (late) and the other is read at
    * the output's own bar (now). Both outputs are symmetric in the two.
    */
   if( optInJawShift > optInTeethShift )
   {
      backUpper = optInJawShift - optInTeethShift;
      lateUpperPeriod = optInJawPeriod;
      nowUpperPeriod = optInTeethPeriod;
   }
   else
   {
      backUpper = optInTeethShift - optInJawShift;
      lateUpperPeriod = optInTeethPeriod;
      nowUpperPeriod = optInJawPeriod;
   }
   if( optInTeethShift > optInLipsShift )
   {
      backLower = optInTeethShift - optInLipsShift;
      lateLowerPeriod = optInTeethPeriod;
      nowLowerPeriod = optInLipsPeriod;
   }
   else
   {
      backLower = optInLipsShift - optInTeethShift;
      lateLowerPeriod = optInLipsPeriod;
      nowLowerPeriod = optInTeethPeriod;
   }

   /* Each line is exactly TA_RMA over the median price, bit for bit: keep
    * rma.c's weights, seed order and one-statement step. Each seeds at its own
    * lookback before the first bar it is read at, so from a given first output
    * bar neither histogram depends on the line it does not read; the teeth is
    * therefore advanced once per histogram.
    */
   lateUpperBeta = (double)(lateUpperPeriod - 1) / (double)lateUpperPeriod;
   lateUpperAlpha = 1.0 - lateUpperBeta;
   nowUpperBeta = (double)(nowUpperPeriod - 1) / (double)nowUpperPeriod;
   nowUpperAlpha = 1.0 - nowUpperBeta;
   lateLowerBeta = (double)(lateLowerPeriod - 1) / (double)lateLowerPeriod;
   lateLowerAlpha = 1.0 - lateLowerBeta;
   nowLowerBeta = (double)(nowLowerPeriod - 1) / (double)nowLowerPeriod;
   nowLowerAlpha = 1.0 - nowLowerBeta;

   lateUpperIdx = startIdx - backUpper;
   lateLowerIdx = startIdx - backLower;

   today = rma_lookback( lateUpperPeriod );
   today = lateUpperIdx - today;
   periodTotal = 0.0;
   for( i=0; i < lateUpperPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   lateUpper = periodTotal / lateUpperPeriod;
   while( today <= lateUpperIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      lateUpper = lateUpperAlpha * medianPrice + lateUpperBeta * lateUpper;
      today++;
   }

   today = rma_lookback( nowUpperPeriod );
   today = startIdx - today;
   periodTotal = 0.0;
   for( i=0; i < nowUpperPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   nowUpper = periodTotal / nowUpperPeriod;
   while( today <= startIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      nowUpper = nowUpperAlpha * medianPrice + nowUpperBeta * nowUpper;
      today++;
   }

   today = rma_lookback( lateLowerPeriod );
   today = lateLowerIdx - today;
   periodTotal = 0.0;
   for( i=0; i < lateLowerPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   lateLower = periodTotal / lateLowerPeriod;
   while( today <= lateLowerIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      lateLower = lateLowerAlpha * medianPrice + lateLowerBeta * lateLower;
      today++;
   }

   today = rma_lookback( nowLowerPeriod );
   today = startIdx - today;
   periodTotal = 0.0;
   for( i=0; i < nowLowerPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   nowLower = periodTotal / nowLowerPeriod;
   while( today <= startIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      nowLower = nowLowerAlpha * medianPrice + nowLowerBeta * nowLower;
      today++;
   }

   /* An output may be aliased onto inHigh or inLow: no store lands on a bar
    * still to be read. A zero spread must come out +0.0. Keep the select: gcc
    * folds the literal 0.0 - fabs(x) into -fabs(x), which is -0.0 there. The
    * smaller of the two differences is a single min; choosing which one to
    * compute is a branch.
    */
   outUpper[0] = fabs( lateUpper - nowUpper );
   spread = lateLower - nowLower;
   negSpread = nowLower - lateLower;
   outLower[0] = spread < negSpread ? spread : negSpread;
   outIdx = 1;
   lateUpperIdx++;
   lateLowerIdx++;

   while( today <= endIdx )
   {
      medianPrice = (inHigh[lateUpperIdx]+inLow[lateUpperIdx])/2.0;
      lateUpper = lateUpperAlpha * medianPrice + lateUpperBeta * lateUpper;
      lateUpperIdx++;
      medianPrice = (inHigh[lateLowerIdx]+inLow[lateLowerIdx])/2.0;
      lateLower = lateLowerAlpha * medianPrice + lateLowerBeta * lateLower;
      lateLowerIdx++;
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      nowUpper = nowUpperAlpha * medianPrice + nowUpperBeta * nowUpper;
      nowLower = nowLowerAlpha * medianPrice + nowLowerBeta * nowLower;
      today++;
      outUpper[outIdx] = fabs( lateUpper - nowUpper );
      spread = lateLower - nowLower;
      negSpread = nowLower - lateLower;
      outLower[outIdx] = spread < negSpread ? spread : negSpread;
      outIdx++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
