/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  010127 MF,CC Initial Version (#789).
 */

/* Starts where the last of PLUS_DI, MINUS_DI and ADX does, each with its own
 * unstable period. ADX takes one period, so its count is the longer one's.
 */
int dmi_lookback(int optInTimePeriod, int optInADXPeriod)
{
   int longestPeriod, retValue, diLookback;

   longestPeriod = max( optInTimePeriod, optInADXPeriod );
   retValue = adx_lookback( longestPeriod ) + optInTimePeriod + optInADXPeriod - 2 * longestPeriod;

   diLookback = plus_di_lookback( optInTimePeriod );
   if( diLookback > retValue )
      retValue = diLookback;
   diLookback = minus_di_lookback( optInTimePeriod );
   if( diLookback > retValue )
      retValue = diLookback;
   return retValue;
}

TA_RetCode dmi(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int optInADXPeriod,
   int *outBegIdx, int *outNBElement,
   double outPlusDI[],
   double outMinusDI[],
   double outADX[])
{
   int today, lookbackTotal, outIdx;
   double prevHigh, kept, prevLow, prevClose, invADXPeriod;
   double prevMinusDM, prevPlusDM, prevTR;
   double price, tempReal, diffP, diffM;
   double up, down, minusDM1, plusDM1, top, bottom;
   double sumDX, prevADX, plusDI, minusDI;
   double heldMinusDM, heldPlusDM, heldTR;

   int i;

   /* Every operation is the one ADX, PLUS_DI and MINUS_DI do, in their order: with
    * equal periods and sums started on the same bar, each output has their bits.
    */
   lookbackTotal = dmi_lookback( optInTimePeriod, optInADXPeriod );

   /* Adjust startIdx to account for the lookback period. */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   *outBegIdx = startIdx;

   prevMinusDM  = 0.0;
   prevPlusDM   = 0.0;
   prevTR       = 0.0;
   invADXPeriod = 1.0 / (double)optInADXPeriod;
   kept         = (double)(optInTimePeriod-1) / (double)optInTimePeriod;
   today        = startIdx - lookbackTotal;
   prevHigh     = inHigh[today];
   prevLow      = inLow[today];
   prevClose    = inClose[today];
   i            = optInTimePeriod-1;
   while( i-- > 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;

      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;

      /* A move counts only above 0 and above the other one. */
      up       = (diffP > 0.0) ? diffP : 0.0;
      down     = (diffM > 0.0) ? diffM : 0.0;
      minusDM1 = (diffM > up) ? diffM : 0.0;
      plusDM1  = (diffP > down) ? diffP : 0.0;
      prevMinusDM += minusDM1;
      prevPlusDM  += plusDM1;

      /* The true range of a bar, from its span with the previous close. */
      top      = (prevClose > prevHigh) ? prevClose : prevHigh;
      bottom   = (prevClose < prevLow) ? prevClose : prevLow;
      tempReal = top - bottom;
      prevTR += tempReal;
      prevClose = inClose[today];
   }

   /* Add up the DX of the first ADX. */
   sumDX = 0.0;
   i = optInADXPeriod;
   while( i-- > 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;

      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;

      up       = (diffP > 0.0) ? diffP : 0.0;
      down     = (diffM > 0.0) ? diffM : 0.0;
      minusDM1 = (diffM > up) ? diffM : 0.0;
      plusDM1  = (diffP > down) ? diffP : 0.0;
      heldMinusDM = prevMinusDM * kept;
      prevMinusDM = heldMinusDM + minusDM1;
      heldPlusDM = prevPlusDM * kept;
      prevPlusDM = heldPlusDM + plusDM1;

      top      = (prevClose > prevHigh) ? prevClose : prevHigh;
      bottom   = (prevClose < prevLow) ? prevClose : prevLow;
      tempReal = top - bottom;
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];

      /* The true range cancels in the DX. The DM total carries the quote unit, so it
       * is tested against the smallest normal double: a fixed band would zero an
       * instrument quoted below it, and under that double the ratio is rounding noise.
       */
      tempReal = prevMinusDM+prevPlusDM;
      if( tempReal >= 2.2250738585072014e-308 )
         sumDX += ta_round_pos( 100.0*(fabs(prevMinusDM-prevPlusDM)/tempReal) );
   }

   /* Calculate the first ADX */
   prevADX = ta_round_pos( sumDX / optInADXPeriod );

   /* Skip the unstable period */
   i = lookbackTotal - (optInTimePeriod + optInADXPeriod - 1);
   while( i-- > 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;

      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;

      up       = (diffP > 0.0) ? diffP : 0.0;
      down     = (diffM > 0.0) ? diffM : 0.0;
      minusDM1 = (diffM > up) ? diffM : 0.0;
      plusDM1  = (diffP > down) ? diffP : 0.0;
      heldMinusDM = prevMinusDM * kept;
      prevMinusDM = heldMinusDM + minusDM1;
      heldPlusDM = prevPlusDM * kept;
      prevPlusDM = heldPlusDM + plusDM1;

      top      = (prevClose > prevHigh) ? prevClose : prevHigh;
      bottom   = (prevClose < prevLow) ? prevClose : prevLow;
      tempReal = top - bottom;
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];

      tempReal = prevMinusDM+prevPlusDM;
      if( tempReal >= 2.2250738585072014e-308 )
      {
         tempReal = ta_round_pos(100.0*(fabs(prevMinusDM-prevPlusDM)/tempReal));
         prevADX = ta_round_pos(prevADX - (prevADX-tempReal)*invADXPeriod);
      }
   }

   /* The true-range sum and the DM total go under the smallest normal double on
    * different bars of a flat run: the DI lines answer 0 there, ADX holds.
    */
   plusDI  = 0.0;
   minusDI = 0.0;
   if( prevTR >= 2.2250738585072014e-308 )
   {
      plusDI  = ta_round_pos(100.0*(prevPlusDM/prevTR));
      minusDI = ta_round_pos(100.0*(prevMinusDM/prevTR));
   }
   outPlusDI[0]  = plusDI;
   outMinusDI[0] = minusDI;
   outADX[0]     = prevADX;
   outIdx = 1;

   while( today < endIdx )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;

      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;

      up       = (diffP > 0.0) ? diffP : 0.0;
      down     = (diffM > 0.0) ? diffM : 0.0;
      minusDM1 = (diffM > up) ? diffM : 0.0;
      plusDM1  = (diffP > down) ? diffP : 0.0;
      heldMinusDM = prevMinusDM * kept;
      prevMinusDM = heldMinusDM + minusDM1;
      heldPlusDM = prevPlusDM * kept;
      prevPlusDM = heldPlusDM + plusDM1;

      top      = (prevClose > prevHigh) ? prevClose : prevHigh;
      bottom   = (prevClose < prevLow) ? prevClose : prevLow;
      tempReal = top - bottom;
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];

      tempReal = prevMinusDM+prevPlusDM;
      if( tempReal >= 2.2250738585072014e-308 )
      {
         tempReal = ta_round_pos(100.0*(fabs(prevMinusDM-prevPlusDM)/tempReal));
         prevADX = ta_round_pos(prevADX - (prevADX-tempReal)*invADXPeriod);
      }

      plusDI  = 0.0;
      minusDI = 0.0;
      if( prevTR >= 2.2250738585072014e-308 )
      {
         plusDI  = ta_round_pos(100.0*(prevPlusDM/prevTR));
         minusDI = ta_round_pos(100.0*(prevMinusDM/prevTR));
      }

      outPlusDI[outIdx]  = plusDI;
      outMinusDI[outIdx] = minusDI;
      outADX[outIdx]     = prevADX;
      outIdx++;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
