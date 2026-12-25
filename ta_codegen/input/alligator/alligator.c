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
 *  110726 MF,CC  First version (issue #584).
 *  122326 MF,CC  The three RMA advance in one pass, without a scratch array.
 */

int alligator_display_shift(int optInJawPeriod, int optInJawShift,
   int optInTeethPeriod, int optInTeethShift,
   int optInLipsPeriod, int optInLipsShift,
   int outputIdx)
{
   if( outputIdx == 0 )
      return optInJawShift;
   if( outputIdx == 1 )
      return optInTeethShift;
   return optInLipsShift;
}

int alligator_lookback(int optInJawPeriod, int optInJawShift,
   int optInTeethPeriod, int optInTeethShift,
   int optInLipsPeriod, int optInLipsShift)
{
   int jawLookback;
   int teethLookback;
   int lipsLookback;
   int lookback;

   (void)optInJawShift;
   (void)optInTeethShift;
   (void)optInLipsShift;

   /* Each term is exactly its leg's rma_lookback, never restated, so all three
    * legs inherit TA_FUNC_UNST_RMA. Nothing orders the periods: any leg can be
    * the longest.
    */
   jawLookback = rma_lookback( optInJawPeriod );
   teethLookback = rma_lookback( optInTeethPeriod );
   lipsLookback = rma_lookback( optInLipsPeriod );

   lookback = jawLookback > teethLookback ? jawLookback : teethLookback;
   return lookback > lipsLookback ? lookback : lipsLookback;
}

TA_RetCode alligator(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInJawPeriod,
   int optInJawShift,
   int optInTeethPeriod,
   int optInTeethShift,
   int optInLipsPeriod,
   int optInLipsShift,
   int *outBegIdx, int *outNBElement,
   double outJaw[],
   double outTeeth[],
   double outLips[])
{
   int today, i, outIdx;
   int lookbackTotal;
   double medianPrice, periodTotal;
   double jaw, jawAlpha, jawBeta;
   double teeth, teethAlpha, teethBeta;
   double lips, lipsAlpha, lipsBeta;

   lookbackTotal = alligator_lookback( optInJawPeriod, optInJawShift,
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

   /* Each leg is exactly TA_RMA over the median price, bit for bit: keep
    * rma.c's weights, seed order and one-statement step. Each seeds at its OWN
    * lookback before startIdx, so no leg moves when another leg's period
    * changes. A caller who wants the short legs converged sets
    * TA_FUNC_UNST_RMA.
    */
   jawBeta = (double)(optInJawPeriod - 1) / (double)optInJawPeriod;
   jawAlpha = 1.0 - jawBeta;
   teethBeta = (double)(optInTeethPeriod - 1) / (double)optInTeethPeriod;
   teethAlpha = 1.0 - teethBeta;
   lipsBeta = (double)(optInLipsPeriod - 1) / (double)optInLipsPeriod;
   lipsAlpha = 1.0 - lipsBeta;

   today = startIdx - rma_lookback( optInJawPeriod );
   periodTotal = 0.0;
   for( i=0; i < optInJawPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   jaw = periodTotal / optInJawPeriod;
   while( today <= startIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      jaw = jawAlpha * medianPrice + jawBeta * jaw;
      today++;
   }

   today = startIdx - rma_lookback( optInTeethPeriod );
   periodTotal = 0.0;
   for( i=0; i < optInTeethPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   teeth = periodTotal / optInTeethPeriod;
   while( today <= startIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      teeth = teethAlpha * medianPrice + teethBeta * teeth;
      today++;
   }

   today = startIdx - rma_lookback( optInLipsPeriod );
   periodTotal = 0.0;
   for( i=0; i < optInLipsPeriod; i++ )
   {
      periodTotal += (inHigh[today]+inLow[today])/2.0;
      today++;
   }
   lips = periodTotal / optInLipsPeriod;
   while( today <= startIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      lips = lipsAlpha * medianPrice + lipsBeta * lips;
      today++;
   }

   /* An output may be aliased onto inHigh or inLow: no store lands on a bar
    * still to be read.
    */
   outJaw[0] = jaw;
   outTeeth[0] = teeth;
   outLips[0] = lips;
   outIdx = 1;

   while( today <= endIdx )
   {
      medianPrice = (inHigh[today]+inLow[today])/2.0;
      today++;
      jaw = jawAlpha * medianPrice + jawBeta * jaw;
      teeth = teethAlpha * medianPrice + teethBeta * teeth;
      lips = lipsAlpha * medianPrice + lipsBeta * lips;
      outJaw[outIdx] = jaw;
      outTeeth[outIdx] = teeth;
      outLips[outIdx] = lips;
      outIdx++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
