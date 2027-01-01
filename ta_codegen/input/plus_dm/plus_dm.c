/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CF       Christo Fogelberg
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  010802 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  122104 MF,CF  Fix#1089506 for when optInTimePeriod is 1.
 *  091326 MF,CC  #411 Wilder step without a divide or a branch.
 *  123026 MF,CC Wilder decay in two steps, on a shorter dependency chain.
 *
 */

int plus_dm_lookback(int optInTimePeriod)
{
   if( optInTimePeriod > 1 )
      return optInTimePeriod + TA_UNSTABLE( TA_FUNC_UNST_PLUS_DM, ta_auto_stabilization_wilder(K, optInTimePeriod) ) - 1;
   else
      return 1;
}

TA_RetCode plus_dm(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, lookbackTotal, outIdx;
   double prevHigh, prevLow, price, tempReal;
   double kept, prevPlusDM;
   double diffP, diffM, plusDM1;
   int i;
   double heldPlusDM;

   /*
    * The DM1 (one period) is base on the largest part of
    * today's range that is outside of yesterdays range.
    *
    * The following 7 cases explain how the +DM and -DM are
    * calculated on one period:
    *
    * Case 1:                       Case 2:
    *    C|                        A|
    *     |                         | C|
    *     | +DM1 = (C-A)           B|  | +DM1 = 0
    *     | -DM1 = 0                   | -DM1 = (B-D)
    * A|  |                           D|
    *  | D|
    * B|
    *
    * Case 3:                       Case 4:
    *    C|                           C|
    *     |                        A|  |
    *     | +DM1 = (C-A)            |  | +DM1 = 0
    *     | -DM1 = 0               B|  | -DM1 = (B-D)
    * A|  |                            |
    *  |  |                           D|
    * B|  |
    *    D|
    *
    * Case 5:                      Case 6:
    * A|                           A| C|
    *  | C| +DM1 = 0                |  |  +DM1 = 0
    *  |  | -DM1 = 0                |  |  -DM1 = 0
    *  | D|                         |  |
    * B|                           B| D|
    *
    *
    * Case 7:
    *
    *    C|
    * A|  |
    *  |  | +DM=0
    * B|  | -DM=0
    *    D|
    *
    * In case 3 and 4, the rule is that the smallest delta between
    * (C-A) and (B-D) determine which of +DM or -DM is zero.
    *
    * In case 7, (C-A) and (B-D) are equal, so both +DM and -DM are
    * zero.
    *
    * The rules remain the same when A=B and C=D (when the highs
    * equal the lows).
    *
    * When calculating the DM over a period > 1, the one-period DM
    * for the desired period are initialy sum. In other word,
    * for a +DM14, sum the +DM1 for the first 14 days (that's
    * 13 values because there is no DM for the first day!)
    * Subsequent DM are calculated using the Wilder's
    * smoothing approach:
    *
    *                                    Previous +DM14
    *  Today's +DM14 = Previous +DM14 -  -------------- + Today's +DM1
    *                                         14
    *
    * Reference:
    *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
    */

   lookbackTotal = plus_dm_lookback( optInTimePeriod );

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

   /* Indicate where the next output should be put
    * in the outReal.
    */
   outIdx = 0;

   /* Trap the case where no smoothing is needed. */
   if( optInTimePeriod <= 1 )
   {
      /* No smoothing needed. Just do a simple DM1
       * for each price bar.
       */
      *outBegIdx = startIdx;
      today = startIdx-1;
      prevHigh = inHigh[today];
      prevLow  = inLow[today];
      while( today < endIdx )
      {
         today++;
         price = inHigh[today];
         diffP    = price-prevHigh; /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM    = prevLow-price;   /* Minus Delta */
         prevLow  = price;
         plusDM1 = diffP > 0.0 ? diffP : 0.0;
         plusDM1 = diffP > diffM ? plusDM1 : 0.0;
         outReal[outIdx++] = plusDM1;
      }

      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   kept = (double)(optInTimePeriod-1) / (double)optInTimePeriod;

   /* Process the initial DM */
   *outBegIdx = startIdx;

   prevPlusDM  = 0.0;
   today       = startIdx - lookbackTotal;
   prevHigh    = inHigh[today];
   prevLow     = inLow[today];
   i           = optInTimePeriod-1;
   while( i-- > 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;

      tempReal = diffP - diffM;
      plusDM1 = tempReal > 0.0 ? diffP : 0.0;
      plusDM1 = diffP > 0.0 ? plusDM1 : 0.0;
      prevPlusDM += plusDM1;
   }

   /* Process subsequent DM */

   /* Skip the unstable period. */
   i = lookbackTotal - (optInTimePeriod - 1);
   while( i-- != 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;
      tempReal = diffP - diffM;
      plusDM1 = tempReal > 0.0 ? diffP : 0.0;
      plusDM1 = diffP > 0.0 ? plusDM1 : 0.0;
      heldPlusDM = prevPlusDM * kept;
      prevPlusDM = heldPlusDM + plusDM1;
   }

   /* Now start to write the output in
    * the caller provided outReal.
    */
   outReal[0] = prevPlusDM;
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

      tempReal = diffP - diffM;
      plusDM1 = tempReal > 0.0 ? diffP : 0.0;
      plusDM1 = diffP > 0.0 ? plusDM1 : 0.0;
      heldPlusDM = prevPlusDM * kept;
      prevPlusDM = heldPlusDM + plusDM1;

      outReal[outIdx++] = prevPlusDM;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={ALL_API,JAVA} the two selects branch in C2: only one is left on a coin flip here */
/* PRAGMA TA_ALT={ALL_API,TS} V8 branches too */
TA_RetCode plus_dm_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, lookbackTotal, outIdx;
   double prevHigh, prevLow, price, tempReal;
   double kept, prevPlusDM;
   double diffP, diffM, plusDM1;
   int i;

   /*
    * The DM1 (one period) is base on the largest part of
    * today's range that is outside of yesterdays range.
    *
    * The following 7 cases explain how the +DM and -DM are
    * calculated on one period:
    *
    * Case 1:                       Case 2:
    *    C|                        A|
    *     |                         | C|
    *     | +DM1 = (C-A)           B|  | +DM1 = 0
    *     | -DM1 = 0                   | -DM1 = (B-D)
    * A|  |                           D|
    *  | D|
    * B|
    *
    * Case 3:                       Case 4:
    *    C|                           C|
    *     |                        A|  |
    *     | +DM1 = (C-A)            |  | +DM1 = 0
    *     | -DM1 = 0               B|  | -DM1 = (B-D)
    * A|  |                            |
    *  |  |                           D|
    * B|  |
    *    D|
    *
    * Case 5:                      Case 6:
    * A|                           A| C|
    *  | C| +DM1 = 0                |  |  +DM1 = 0
    *  |  | -DM1 = 0                |  |  -DM1 = 0
    *  | D|                         |  |
    * B|                           B| D|
    *
    *
    * Case 7:
    *
    *    C|
    * A|  |
    *  |  | +DM=0
    * B|  | -DM=0
    *    D|
    *
    * In case 3 and 4, the rule is that the smallest delta between
    * (C-A) and (B-D) determine which of +DM or -DM is zero.
    *
    * In case 7, (C-A) and (B-D) are equal, so both +DM and -DM are
    * zero.
    *
    * The rules remain the same when A=B and C=D (when the highs
    * equal the lows).
    *
    * When calculating the DM over a period > 1, the one-period DM
    * for the desired period are initialy sum. In other word,
    * for a +DM14, sum the +DM1 for the first 14 days (that's
    * 13 values because there is no DM for the first day!)
    * Subsequent DM are calculated using the Wilder's
    * smoothing approach:
    *
    *                                    Previous +DM14
    *  Today's +DM14 = Previous +DM14 -  -------------- + Today's +DM1
    *                                         14
    *
    * Reference:
    *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
    */

   lookbackTotal = plus_dm_lookback( optInTimePeriod );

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

   /* Indicate where the next output should be put
    * in the outReal.
    */
   outIdx = 0;

   /* Trap the case where no smoothing is needed. */
   if( optInTimePeriod <= 1 )
   {
      /* No smoothing needed. Just do a simple DM1
       * for each price bar.
       */
      *outBegIdx = startIdx;
      today = startIdx-1;
      prevHigh = inHigh[today];
      prevLow  = inLow[today];
      while( today < endIdx )
      {
         today++;
         price = inHigh[today];
         diffP    = price-prevHigh; /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM    = prevLow-price;   /* Minus Delta */
         prevLow  = price;
         plusDM1 = diffP > 0.0 ? diffP : 0.0;
         plusDM1 = diffP > diffM ? plusDM1 : 0.0;
         outReal[outIdx++] = plusDM1;
      }

      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   kept = (double)(optInTimePeriod-1) / (double)optInTimePeriod;

   /* Process the initial DM */
   *outBegIdx = startIdx;

   prevPlusDM  = 0.0;
   today       = startIdx - lookbackTotal;
   prevHigh    = inHigh[today];
   prevLow     = inLow[today];
   i           = optInTimePeriod-1;
   while( i-- > 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;

      tempReal = diffP - diffM;
      plusDM1 = tempReal > 0.0 ? diffP : 0.0;
      tempReal = prevPlusDM + plusDM1;
      prevPlusDM = prevPlusDM > tempReal ? prevPlusDM : tempReal;
   }

   /* Process subsequent DM */

   /* Skip the unstable period. */
   i = lookbackTotal - (optInTimePeriod - 1);
   while( i-- != 0 )
   {
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;
      tempReal = diffP - diffM;
      plusDM1 = tempReal > 0.0 ? diffP : 0.0;
      tempReal = prevPlusDM * kept;
      prevPlusDM = tempReal + plusDM1;
      prevPlusDM = tempReal > prevPlusDM ? tempReal : prevPlusDM;
   }

   /* Now start to write the output in
    * the caller provided outReal.
    */
   outReal[0] = prevPlusDM;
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

      tempReal = diffP - diffM;
      plusDM1 = tempReal > 0.0 ? diffP : 0.0;
      tempReal = prevPlusDM * kept;
      prevPlusDM = tempReal + plusDM1;
      prevPlusDM = tempReal > prevPlusDM ? tempReal : prevPlusDM;

      outReal[outIdx++] = prevPlusDM;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
