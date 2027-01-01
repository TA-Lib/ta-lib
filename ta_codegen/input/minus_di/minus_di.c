/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AM       Adrian Michel
 *  MIF      Mirek Fontan (mira@fontan.cz)
 *  CF       Christo Fogelberg
 *  CC       Claude Code (AI assistant)
 *  AD       Anshul Desai
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  010802 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  082303 MF    Fix #792298. Remove rounding. Bug reported by AM.
 *  062704 MF    Fix #965557. Div by zero bug reported by MIF.
 *  122204 MF,CF Fix #1090231. Issues when period is 1.
 *  082326 MF,CC Fix #253. Test the true range exactly instead of against the
 *               fixed TA_IS_ZERO band, which zeroed the index for any
 *               instrument quoted small enough to fall under it.
 *  091326 MF,CC #411 Wilder steps without a divide or a branch.
 *  120226 MF,CC 0 once the true-range sum decays below the smallest normal
 *               double (#633).
 *  121826 AD    A period of 1 returns a percentage too (#735).
 *  123026 MF,CC Wilder decay in two steps, on a shorter dependency chain.
 */

int minus_di_lookback(int optInTimePeriod)
{
   if( optInTimePeriod > 1 )
      return optInTimePeriod + TA_UNSTABLE( TA_FUNC_UNST_MINUS_DI, ta_auto_stabilization_wilder_ratio(K, optInTimePeriod) );
   else
      return 1;
}

TA_RetCode minus_di(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, lookbackTotal, outIdx;
   double prevHigh, kept, prevLow, prevClose;
   double prevMinusDM, prevTR;
   double price, tempReal, diffP, diffM, minusDM1;
   double heldMinusDM, heldTR;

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
    *  |  | +DM1=0
    * B|  | -DM1=0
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
    * for a -DM14, sum the -DM1 for the first 14 days (that's
    * 13 values because there is no DM for the first day!)
    * Subsequent DM are calculated using the Wilder's
    * smoothing approach:
    *
    *                                    Previous -DM14
    *  Today's -DM14 = Previous -DM14 -  -------------- + Today's -DM1
    *                                         14
    *
    * Calculation of a -DI14 is as follow:
    *
    *               -DM14
    *     -DI14 =  --------
    *                TR14
    *
    * Calculation of the TR14 is:
    *
    *                                   Previous TR14
    *    Today's TR14 = Previous TR14 - -------------- + Today's TR1
    *                                         14
    *
    *    The first TR14 is the summation of the first 14 TR1. See the
    *    TA_TRANGE function on how to calculate the true range.
    *
    * Reference:
    *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
    */

   /* Original implementation from Wilder's book was doing some integer
    * rounding in its calculations.
    *
    * This was understandable in the context that at the time the book
    * was written, most user were doing the calculation by hand.
    *
    * For a computer, rounding is unnecessary (and even problematic when inputs
    * are close to 1).
    *
    * TA-Lib does not do the rounding.
    */
   lookbackTotal = minus_di_lookback( optInTimePeriod );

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
      /* No smoothing needed. Just do the following:
       * for each price bar.
       *          -DM1
       *   -DI1 = ----
       *           TR1
       */
      *outBegIdx = startIdx;
      today = startIdx-1;
      prevHigh  = inHigh[today];
      prevLow   = inLow[today];
      prevClose = inClose[today];
      while( today < endIdx )
      {
         today++;
         price = inHigh[today];
         diffP    = price-prevHigh; /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM    = prevLow-price;   /* Minus Delta */
         prevLow  = price;
         if( (diffM > 0) && (diffP < diffM) )
         {
            /* Case 2 and 4: +DM=0,-DM=diffM */
            tempReal = ta_true_range(prevHigh, prevLow, prevClose);
            if( tempReal <= 0.0 )
               outReal[outIdx++] = (double)0.0;
            else
               outReal[outIdx++] = 100.0*(diffM/tempReal);
         }
         else
            outReal[outIdx++] = (double)0.0;
         prevClose = inClose[today];
      }

      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   kept = (double)(optInTimePeriod-1) / (double)optInTimePeriod;

   /* Process the initial DM and TR */
   *outBegIdx = today = startIdx;

   prevMinusDM = 0.0;
   prevTR      = 0.0;
   today       = startIdx - lookbackTotal;
   prevHigh    = inHigh[today];
   prevLow     = inLow[today];
   prevClose   = inClose[today];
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
      tempReal = diffM - diffP;
      minusDM1 = tempReal > 0.0 ? diffM : 0.0;
      minusDM1 = diffM > 0.0 ? minusDM1 : 0.0;
      prevMinusDM += minusDM1;

      tempReal = ta_true_range(prevHigh, prevLow, prevClose);
      prevTR += tempReal;
      prevClose = inClose[today];
   }

   /* Process subsequent DI */

   /* Skip the unstable period. Note that this loop must be executed
    * at least ONCE to calculate the first DI.
    */
   i = lookbackTotal - (optInTimePeriod - 1);
   while( i-- != 0 )
   {
      /* Calculate the prevMinusDM */
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;
      tempReal = diffM - diffP;
      minusDM1 = tempReal > 0.0 ? diffM : 0.0;
      minusDM1 = diffM > 0.0 ? minusDM1 : 0.0;
      heldMinusDM = prevMinusDM * kept;
      prevMinusDM = heldMinusDM + minusDM1;

      /* Calculate the prevTR */
      tempReal = ta_true_range(prevHigh, prevLow, prevClose);
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];
   }

   /* Now start to write the output in
    * the caller provided outReal.
    */
   /* prevTR is tested against the smallest normal double, not a band: a true
    * range carries the quote unit, so a fixed TA_IS_ZERO band zeroes the index
    * for any instrument quoted below it (issue #253). Not against 0 either: in
    * a flat run prevTR and the DM sum only decay, and on their subnormal floor
    * the quotient is rounding noise.
    */
   if( prevTR >= 2.2250738585072014e-308 )
      outReal[0] = ta_round_pos(100.0*(prevMinusDM/prevTR));
   else
      outReal[0] = 0.0;
   outIdx = 1;

   while( today < endIdx )
   {
      /* Calculate the prevMinusDM */
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;
      tempReal = diffM - diffP;
      minusDM1 = tempReal > 0.0 ? diffM : 0.0;
      minusDM1 = diffM > 0.0 ? minusDM1 : 0.0;
      heldMinusDM = prevMinusDM * kept;
      prevMinusDM = heldMinusDM + minusDM1;

      /* Calculate the prevTR */
      tempReal = ta_true_range(prevHigh, prevLow, prevClose);
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];

      /* Calculate the DI. The value is rounded (see Wilder book). */
      if( prevTR >= 2.2250738585072014e-308 )
         outReal[outIdx++] = ta_round_pos(100.0*(prevMinusDM/prevTR));
      else
         outReal[outIdx++] = 0.0;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={ALL_API,JAVA} the two selects branch in C2: only one is left on a coin flip here */
/* PRAGMA TA_ALT={ALL_API,TS} V8 branches too */
TA_RetCode minus_di_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, lookbackTotal, outIdx;
   double prevHigh, kept, prevLow, prevClose;
   double prevMinusDM, prevTR;
   double price, tempReal, diffP, diffM, minusDM1;
   double heldTR;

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
    *  |  | +DM1=0
    * B|  | -DM1=0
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
    * for a -DM14, sum the -DM1 for the first 14 days (that's
    * 13 values because there is no DM for the first day!)
    * Subsequent DM are calculated using the Wilder's
    * smoothing approach:
    *
    *                                    Previous -DM14
    *  Today's -DM14 = Previous -DM14 -  -------------- + Today's -DM1
    *                                         14
    *
    * Calculation of a -DI14 is as follow:
    *
    *               -DM14
    *     -DI14 =  --------
    *                TR14
    *
    * Calculation of the TR14 is:
    *
    *                                   Previous TR14
    *    Today's TR14 = Previous TR14 - -------------- + Today's TR1
    *                                         14
    *
    *    The first TR14 is the summation of the first 14 TR1. See the
    *    TA_TRANGE function on how to calculate the true range.
    *
    * Reference:
    *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
    */

   /* Original implementation from Wilder's book was doing some integer
    * rounding in its calculations.
    *
    * This was understandable in the context that at the time the book
    * was written, most user were doing the calculation by hand.
    *
    * For a computer, rounding is unnecessary (and even problematic when inputs
    * are close to 1).
    *
    * TA-Lib does not do the rounding.
    */
   lookbackTotal = minus_di_lookback( optInTimePeriod );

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
      /* No smoothing needed. Just do the following:
       * for each price bar.
       *          -DM1
       *   -DI1 = ----
       *           TR1
       */
      *outBegIdx = startIdx;
      today = startIdx-1;
      prevHigh  = inHigh[today];
      prevLow   = inLow[today];
      prevClose = inClose[today];
      while( today < endIdx )
      {
         today++;
         price = inHigh[today];
         diffP    = price-prevHigh; /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM    = prevLow-price;   /* Minus Delta */
         prevLow  = price;
         if( (diffM > 0) && (diffP < diffM) )
         {
            /* Case 2 and 4: +DM=0,-DM=diffM */
            tempReal = ta_true_range(prevHigh, prevLow, prevClose);
            if( tempReal <= 0.0 )
               outReal[outIdx++] = (double)0.0;
            else
               outReal[outIdx++] = 100.0*(diffM/tempReal);
         }
         else
            outReal[outIdx++] = (double)0.0;
         prevClose = inClose[today];
      }

      *outNBElement = outIdx;
      return TA_SUCCESS;
   }

   kept = (double)(optInTimePeriod-1) / (double)optInTimePeriod;

   /* Process the initial DM and TR */
   *outBegIdx = today = startIdx;

   prevMinusDM = 0.0;
   prevTR      = 0.0;
   today       = startIdx - lookbackTotal;
   prevHigh    = inHigh[today];
   prevLow     = inLow[today];
   prevClose   = inClose[today];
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
      tempReal = diffM - diffP;
      minusDM1 = tempReal > 0.0 ? diffM : 0.0;
      tempReal = prevMinusDM + minusDM1;
      prevMinusDM = prevMinusDM > tempReal ? prevMinusDM : tempReal;

      tempReal = ta_true_range(prevHigh, prevLow, prevClose);
      prevTR += tempReal;
      prevClose = inClose[today];
   }

   /* Process subsequent DI */

   /* Skip the unstable period. Note that this loop must be executed
    * at least ONCE to calculate the first DI.
    */
   i = lookbackTotal - (optInTimePeriod - 1);
   while( i-- != 0 )
   {
      /* Calculate the prevMinusDM */
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;
      tempReal = diffM - diffP;
      minusDM1 = tempReal > 0.0 ? diffM : 0.0;
      tempReal = prevMinusDM * kept;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = tempReal > prevMinusDM ? tempReal : prevMinusDM;

      /* Calculate the prevTR */
      tempReal = ta_true_range(prevHigh, prevLow, prevClose);
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];
   }

   /* Now start to write the output in
    * the caller provided outReal.
    */
   /* prevTR is tested against the smallest normal double, not a band: a true
    * range carries the quote unit, so a fixed TA_IS_ZERO band zeroes the index
    * for any instrument quoted below it (issue #253). Not against 0 either: in
    * a flat run prevTR and the DM sum only decay, and on their subnormal floor
    * the quotient is rounding noise.
    */
   if( prevTR >= 2.2250738585072014e-308 )
      outReal[0] = ta_round_pos(100.0*(prevMinusDM/prevTR));
   else
      outReal[0] = 0.0;
   outIdx = 1;

   while( today < endIdx )
   {
      /* Calculate the prevMinusDM */
      today++;
      price = inHigh[today];
      diffP    = price-prevHigh; /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM    = prevLow-price;   /* Minus Delta */
      prevLow  = price;
      tempReal = diffM - diffP;
      minusDM1 = tempReal > 0.0 ? diffM : 0.0;
      tempReal = prevMinusDM * kept;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = tempReal > prevMinusDM ? tempReal : prevMinusDM;

      /* Calculate the prevTR */
      tempReal = ta_true_range(prevHigh, prevLow, prevClose);
      heldTR = prevTR * kept;
      prevTR = heldTR + tempReal;
      prevClose = inClose[today];

      /* Calculate the DI. The value is rounded (see Wilder book). */
      if( prevTR >= 2.2250738585072014e-308 )
         outReal[outIdx++] = ta_round_pos(100.0*(prevMinusDM/prevTR));
      else
         outReal[outIdx++] = 0.0;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
