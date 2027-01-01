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

   /**
    * Number of leading input bars {@link Core#dmi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Wilder smoothing period of +DI and -DI (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInADXPeriod Wilder smoothing period of the ADX (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int dmiLookback( int optInTimePeriod, int optInADXPeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      if( optInADXPeriod == Integer.MIN_VALUE ) {
         optInADXPeriod = 14;
      } else if( optInADXPeriod < 2 || optInADXPeriod > 100000 ) {
         return -1;
      }
      int longestPeriod;
      int retValue;
      int diLookback;
      longestPeriod = optInTimePeriod;
      if( optInADXPeriod > longestPeriod ) {
         longestPeriod = optInADXPeriod;
      }
      retValue = adxLookback(longestPeriod) + optInTimePeriod + optInADXPeriod - 2 * longestPeriod;
      diLookback = plusDiLookback(optInTimePeriod);
      if( diLookback > retValue ) {
         retValue = diLookback;
      }
      diLookback = minusDiLookback(optInTimePeriod);
      if( diLookback > retValue ) {
         retValue = diLookback;
      }
      return retValue ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#dmi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Wilder smoothing period of +DI and -DI (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInADXPeriod Wilder smoothing period of the ADX (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int dmiDisplayShift( int optInTimePeriod, int optInADXPeriod, int outputIdx )
   {
      if( dmiLookback( optInTimePeriod, optInADXPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode dmiImpl( int startIdx,
                    int endIdx,
                    double inHigh[],
                    double inLow[],
                    double inClose[],
                    int optInTimePeriod,
                    int optInADXPeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outPlusDI[],
                    double outMinusDI[],
                    double outADX[] )
   {
      int today;
      int lookbackTotal;
      int outIdx;
      double prevHigh;
      double kept;
      double prevLow;
      double prevClose;
      double invADXPeriod;
      double prevMinusDM;
      double prevPlusDM;
      double prevTR;
      double price;
      double tempReal;
      double diffP;
      double diffM;
      double minusSel;
      double plusSel;
      double minusDM1;
      double plusDM1;
      double sumDX;
      double prevADX;
      double plusDI;
      double minusDI;
      double heldMinusDM;
      double heldPlusDM;
      double heldTR;
      int i;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInADXPeriod == Integer.MIN_VALUE ) {
         optInADXPeriod = 14;
      } else if( optInADXPeriod < 2 || optInADXPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outPlusDI == outMinusDI || outPlusDI == outADX || outMinusDI == outADX ) {
         return RetCode.BAD_PARAM ;
      }
      /* Every operation is the one ADX, PLUS_DI and MINUS_DI do, in their order: with
       * equal periods and sums started on the same bar, each output has their bits.
       */
      lookbackTotal = dmiLookback(optInTimePeriod, optInADXPeriod);
      /* Adjust startIdx to account for the lookback period. */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      prevMinusDM = 0.0;
      prevPlusDM = 0.0;
      prevTR = 0.0;
      invADXPeriod = 1.0 / (double)optInADXPeriod;
      kept = (double)(optInTimePeriod - 1) / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      prevHigh = inHigh[today];
      prevLow = inLow[today];
      prevClose = inClose[today];
      i = optInTimePeriod - 1;
      while( i-- > 0 ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         /* Gate on the leg subtraction first, then on the sign: comparing diffM > diffP
          * directly, or testing the sign first, lets gcc thread the selects back into
          * branches. a-b > 0.0 is exactly a > b for any in-domain difference.
          */
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         prevMinusDM += minusDM1;
         prevPlusDM += plusDM1;
         double _true_range_0;
         double range_0 = prevHigh - prevLow;
         double tmp_0 = Math.abs(prevHigh - prevClose);
         if( tmp_0 > range_0 ) {
            range_0 = tmp_0;
         }
         tmp_0 = Math.abs(prevLow - prevClose);
         if( tmp_0 > range_0 ) {
            range_0 = tmp_0;
         }
         _true_range_0 = range_0;
         tempReal = _true_range_0;
         prevTR += tempReal;
         prevClose = inClose[today];
      }
      /* Add up the DX of the first ADX. */
      sumDX = 0.0;
      i = optInADXPeriod;
      while( i-- > 0 ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_1;
         double range_1 = prevHigh - prevLow;
         double tmp_1 = Math.abs(prevHigh - prevClose);
         if( tmp_1 > range_1 ) {
            range_1 = tmp_1;
         }
         tmp_1 = Math.abs(prevLow - prevClose);
         if( tmp_1 > range_1 ) {
            range_1 = tmp_1;
         }
         _true_range_1 = range_1;
         tempReal = _true_range_1;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = inClose[today];
         /* The true range cancels in the DX. The DM total carries the quote unit, so it
          * is tested against the smallest normal double: a fixed band would zero an
          * instrument quoted below it, and under that double the ratio is rounding noise.
          */
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            sumDX += (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
         }
      }
      /* Calculate the first ADX */
      prevADX = (sumDX / optInADXPeriod);
      /* Skip the unstable period */
      i = lookbackTotal - (optInTimePeriod + optInADXPeriod - 1);
      while( i-- > 0 ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_2;
         double range_2 = prevHigh - prevLow;
         double tmp_2 = Math.abs(prevHigh - prevClose);
         if( tmp_2 > range_2 ) {
            range_2 = tmp_2;
         }
         tmp_2 = Math.abs(prevLow - prevClose);
         if( tmp_2 > range_2 ) {
            range_2 = tmp_2;
         }
         _true_range_2 = range_2;
         tempReal = _true_range_2;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
         }
      }
      /* The true-range sum and the DM total go under the smallest normal double on
       * different bars of a flat run: the DI lines answer 0 there, ADX holds.
       */
      plusDI = 0.0;
      minusDI = 0.0;
      if( prevTR >= 2.2250738585072014e-308 ) {
         plusDI = (100.0 * (prevPlusDM / prevTR));
         minusDI = (100.0 * (prevMinusDM / prevTR));
      }
      outPlusDI[0] = plusDI;
      outMinusDI[0] = minusDI;
      outADX[0] = prevADX;
      outIdx = 1;
      while( today < endIdx ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_3;
         double range_3 = prevHigh - prevLow;
         double tmp_3 = Math.abs(prevHigh - prevClose);
         if( tmp_3 > range_3 ) {
            range_3 = tmp_3;
         }
         tmp_3 = Math.abs(prevLow - prevClose);
         if( tmp_3 > range_3 ) {
            range_3 = tmp_3;
         }
         _true_range_3 = range_3;
         tempReal = _true_range_3;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
         }
         plusDI = 0.0;
         minusDI = 0.0;
         if( prevTR >= 2.2250738585072014e-308 ) {
            plusDI = (100.0 * (prevPlusDM / prevTR));
            minusDI = (100.0 * (prevMinusDM / prevTR));
         }
         outPlusDI[outIdx] = plusDI;
         outMinusDI[outIdx] = minusDI;
         outADX[outIdx] = prevADX;
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode dmiImpl( int startIdx,
                    int endIdx,
                    float inHigh[],
                    float inLow[],
                    float inClose[],
                    int optInTimePeriod,
                    int optInADXPeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outPlusDI[],
                    double outMinusDI[],
                    double outADX[] )
   {
      int today;
      int lookbackTotal;
      int outIdx;
      double prevHigh;
      double kept;
      double prevLow;
      double prevClose;
      double invADXPeriod;
      double prevMinusDM;
      double prevPlusDM;
      double prevTR;
      double price;
      double tempReal;
      double diffP;
      double diffM;
      double minusSel;
      double plusSel;
      double minusDM1;
      double plusDM1;
      double sumDX;
      double prevADX;
      double plusDI;
      double minusDI;
      double heldMinusDM;
      double heldPlusDM;
      double heldTR;
      int i;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInADXPeriod == Integer.MIN_VALUE ) {
         optInADXPeriod = 14;
      } else if( optInADXPeriod < 2 || optInADXPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outPlusDI == outMinusDI || outPlusDI == outADX || outMinusDI == outADX ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = dmiLookback(optInTimePeriod, optInADXPeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      prevMinusDM = 0.0;
      prevPlusDM = 0.0;
      prevTR = 0.0;
      invADXPeriod = 1.0 / (double)optInADXPeriod;
      kept = (double)(optInTimePeriod - 1) / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      prevHigh = (double)inHigh[today];
      prevLow = (double)inLow[today];
      prevClose = (double)inClose[today];
      i = optInTimePeriod - 1;
      while( i-- > 0 ) {
         today += 1;
         price = (double)inHigh[today];
         diffP = price - prevHigh;
         prevHigh = price;
         price = (double)inLow[today];
         diffM = prevLow - price;
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         prevMinusDM += minusDM1;
         prevPlusDM += plusDM1;
         double _true_range_0;
         double range_0 = prevHigh - prevLow;
         double tmp_0 = Math.abs(prevHigh - prevClose);
         if( tmp_0 > range_0 ) {
            range_0 = tmp_0;
         }
         tmp_0 = Math.abs(prevLow - prevClose);
         if( tmp_0 > range_0 ) {
            range_0 = tmp_0;
         }
         _true_range_0 = range_0;
         tempReal = _true_range_0;
         prevTR += tempReal;
         prevClose = (double)inClose[today];
      }
      sumDX = 0.0;
      i = optInADXPeriod;
      while( i-- > 0 ) {
         today += 1;
         price = (double)inHigh[today];
         diffP = price - prevHigh;
         prevHigh = price;
         price = (double)inLow[today];
         diffM = prevLow - price;
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_1;
         double range_1 = prevHigh - prevLow;
         double tmp_1 = Math.abs(prevHigh - prevClose);
         if( tmp_1 > range_1 ) {
            range_1 = tmp_1;
         }
         tmp_1 = Math.abs(prevLow - prevClose);
         if( tmp_1 > range_1 ) {
            range_1 = tmp_1;
         }
         _true_range_1 = range_1;
         tempReal = _true_range_1;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = (double)inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            sumDX += (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
         }
      }
      prevADX = (sumDX / optInADXPeriod);
      i = lookbackTotal - (optInTimePeriod + optInADXPeriod - 1);
      while( i-- > 0 ) {
         today += 1;
         price = (double)inHigh[today];
         diffP = price - prevHigh;
         prevHigh = price;
         price = (double)inLow[today];
         diffM = prevLow - price;
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_2;
         double range_2 = prevHigh - prevLow;
         double tmp_2 = Math.abs(prevHigh - prevClose);
         if( tmp_2 > range_2 ) {
            range_2 = tmp_2;
         }
         tmp_2 = Math.abs(prevLow - prevClose);
         if( tmp_2 > range_2 ) {
            range_2 = tmp_2;
         }
         _true_range_2 = range_2;
         tempReal = _true_range_2;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = (double)inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
         }
      }
      plusDI = 0.0;
      minusDI = 0.0;
      if( prevTR >= 2.2250738585072014e-308 ) {
         plusDI = (100.0 * (prevPlusDM / prevTR));
         minusDI = (100.0 * (prevMinusDM / prevTR));
      }
      outPlusDI[0] = plusDI;
      outMinusDI[0] = minusDI;
      outADX[0] = prevADX;
      outIdx = 1;
      while( today < endIdx ) {
         today += 1;
         price = (double)inHigh[today];
         diffP = price - prevHigh;
         prevHigh = price;
         price = (double)inLow[today];
         diffM = prevLow - price;
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_3;
         double range_3 = prevHigh - prevLow;
         double tmp_3 = Math.abs(prevHigh - prevClose);
         if( tmp_3 > range_3 ) {
            range_3 = tmp_3;
         }
         tmp_3 = Math.abs(prevLow - prevClose);
         if( tmp_3 > range_3 ) {
            range_3 = tmp_3;
         }
         _true_range_3 = range_3;
         tempReal = _true_range_3;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = (double)inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
         }
         plusDI = 0.0;
         minusDI = 0.0;
         if( prevTR >= 2.2250738585072014e-308 ) {
            plusDI = (100.0 * (prevPlusDM / prevTR));
            minusDI = (100.0 * (prevMinusDM / prevTR));
         }
         outPlusDI[outIdx] = plusDI;
         outMinusDI[outIdx] = minusDI;
         outADX[outIdx] = prevADX;
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Wilder's Directional Movement System in one call: +DI and -DI say which
    * way the market moves, ADX says how strong the trend is. +DI above -DI
    * means upward movement dominates, and the reverse for downward movement. A
    * crossing of the two lines is read as a change of direction. ADX rises with
    * the strength of a trend in either direction, and readings above 25 are
    * commonly taken as trending.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dmi">ta-lib.org/functions/dmi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Wilder's original integer rounding is not applied.</li>
    * <li>The outputs are in the order +DI, -DI, ADX. Some platforms return ADX first.</li>
    * <li>With equal periods, and from the first bar of the series, the three lines are the values of {@code PLUS_DI}, {@code MINUS_DI} and {@code ADX}. They share one start, so the earlier bars {@code PLUS_DI} and {@code MINUS_DI} can answer are not returned.</li>
    * <li>When {@code startIdx} is further into the series, +DI and -DI start their sums earlier than {@code PLUS_DI} and {@code MINUS_DI} do, because ADX needs those bars. The difference fades as the smoothing advances.</li>
    * <li>The unstable periods are those of {@code PLUS_DI}, {@code MINUS_DI} and {@code ADX}, and the output starts where the last of the three would.</li>
    * <li>While both smoothed directional movements are 0, DX is undefined and ADX keeps its previous value.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#dmiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Wilder smoothing period of +DI and -DI (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInADXPeriod Wilder smoothing period of the ADX (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outPlusDI +DI, the strength of upward movement (0-100) Must hold at
    *        least {@code endIdx - max(startIdx, dmiLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outMinusDI -DI, the strength of downward movement (0-100) Must hold
    *        at least {@code endIdx - max(startIdx, dmiLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outADX ADX, the strength of the trend in either direction (0-100)
    *        Must hold at least {@code endIdx - max(startIdx, dmiLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#adx
    * @see Core#plusDi
    * @see Core#minusDi
    * @see Core#dx
    * @see Core#adxr
    * @see Core#plusDm
    * @see Core#minusDm
    * @see Core#trange
    */
   public OutRange dmi( int startIdx,
                        int endIdx,
                        double inHigh[],
                        double inLow[],
                        double inClose[],
                        int optInTimePeriod,
                        int optInADXPeriod,
                        double outPlusDI[],
                        double outMinusDI[],
                        double outADX[] )
   {
      requireIndexRange("DMI", startIdx, endIdx);
      int guardStart = clampedStart("DMI", startIdx, dmiLookback(optInTimePeriod, optInADXPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DMI", "inHigh", inHigh, guardInLen);
      requireLength("DMI", "inLow", inLow, guardInLen);
      requireLength("DMI", "inClose", inClose, guardInLen);
      requireLength("DMI", "outPlusDI", outPlusDI, guardOutLen);
      requireLength("DMI", "outMinusDI", outMinusDI, guardOutLen);
      requireLength("DMI", "outADX", outADX, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = dmiImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DMI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Wilder's Directional Movement System in one call: +DI and -DI say which
    * way the market moves, ADX says how strong the trend is. +DI above -DI
    * means upward movement dominates, and the reverse for downward movement. A
    * crossing of the two lines is read as a change of direction. ADX rises with
    * the strength of a trend in either direction, and readings above 25 are
    * commonly taken as trending.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/dmi">ta-lib.org/functions/dmi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Wilder's original integer rounding is not applied.</li>
    * <li>The outputs are in the order +DI, -DI, ADX. Some platforms return ADX first.</li>
    * <li>With equal periods, and from the first bar of the series, the three lines are the values of {@code PLUS_DI}, {@code MINUS_DI} and {@code ADX}. They share one start, so the earlier bars {@code PLUS_DI} and {@code MINUS_DI} can answer are not returned.</li>
    * <li>When {@code startIdx} is further into the series, +DI and -DI start their sums earlier than {@code PLUS_DI} and {@code MINUS_DI} do, because ADX needs those bars. The difference fades as the smoothing advances.</li>
    * <li>The unstable periods are those of {@code PLUS_DI}, {@code MINUS_DI} and {@code ADX}, and the output starts where the last of the three would.</li>
    * <li>While both smoothed directional movements are 0, DX is undefined and ADX keeps its previous value.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#dmiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Wilder smoothing period of +DI and -DI (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInADXPeriod Wilder smoothing period of the ADX (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outPlusDI +DI, the strength of upward movement (0-100) Must hold at
    *        least {@code endIdx - max(startIdx, dmiLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outMinusDI -DI, the strength of downward movement (0-100) Must hold
    *        at least {@code endIdx - max(startIdx, dmiLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outADX ADX, the strength of the trend in either direction (0-100)
    *        Must hold at least {@code endIdx - max(startIdx, dmiLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#adx
    * @see Core#plusDi
    * @see Core#minusDi
    * @see Core#dx
    * @see Core#adxr
    * @see Core#plusDm
    * @see Core#minusDm
    * @see Core#trange
    */
   public OutRange dmi( int startIdx,
                        int endIdx,
                        float inHigh[],
                        float inLow[],
                        float inClose[],
                        int optInTimePeriod,
                        int optInADXPeriod,
                        double outPlusDI[],
                        double outMinusDI[],
                        double outADX[] )
   {
      requireIndexRange("DMI", startIdx, endIdx);
      int guardStart = clampedStart("DMI", startIdx, dmiLookback(optInTimePeriod, optInADXPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DMI", "inHigh", inHigh, guardInLen);
      requireLength("DMI", "inLow", inLow, guardInLen);
      requireLength("DMI", "inClose", inClose, guardInLen);
      requireLength("DMI", "outPlusDI", outPlusDI, guardOutLen);
      requireLength("DMI", "outMinusDI", outMinusDI, guardOutLen);
      requireLength("DMI", "outADX", outADX, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = dmiImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DMI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live DMI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#dmi} over the same series.
    * Open with {@link Core#dmiOpen}; there is no close — the handle is
    * ordinary heap state, unreferenced handles are simply garbage-collected.
    * <p>Concurrency: a handle is single-writer — {@code update}, {@code peek},
    * {@code value} and {@code clone} must not race with an {@code update} on
    * the same handle. With no concurrent {@code update}, {@code peek}/
    * {@code value}/{@code clone} never write the stream and may be called
    * concurrently after safe publication. Independent streams (a
    * {@code clone()} result included) are fully independent.
    * <p>Not serializable by design: to checkpoint, retain the history and
    * re-open — the result is bit-identical by contract.
    */
   public static final class DmiStream {
      private double prevHigh;
      private double kept;
      private double prevLow;
      private double prevClose;
      private double invADXPeriod;
      private double prevMinusDM;
      private double prevPlusDM;
      private double prevTR;
      private double prevADX;
      private double cur_outPlusDI;
      private double cur_outMinusDI;
      private double cur_outADX;
      private int outRangeBegIdx;
      private int outRangeCount;

      private DmiStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#dmi} reports over the same bars: the
       * opener sets it to {@code (lookback, historyLen - lookback)}, every
       * accepted {@code update} adds one to the count — a rejected one
       * changes nothing, and neither does {@code peek} — and
       * {@code clone()} carries it verbatim. A plain
       * {@code open} hands back only the last value, a subset of this range,
       * because the caller chose not to take the fill.
       * <p>The last bar it can reach is {@link Core#INDEX_MAX}; past that
       * {@code update} and {@code advance} throw
       * {@link IndexOutOfBoundsException}.
       */
      public OutRange outRange() { return new OutRange(outRangeBegIdx, outRangeCount); }

      /**
       * Count one bar this stream was not fed: {@link #outRange()} advances
       * by one and nothing else moves — {@link #value(DmiOut)} keeps answering the previous
       * output, which is this bar's output too.
       * <p>For a bar the caller leaves out: one an {@code update} rejected
       * and that will not be re-fed, or a session with no print. Without it
       * two handles on one feed drift a bar apart when only one of them skips.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, the last one the batch tier
       * can address and the last this handle will count. {@code update}
       * throws the same there.
       */
      public void advance() {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("DMI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private DmiStream( DmiStream other ) {
         this.prevHigh = other.prevHigh;
         this.kept = other.kept;
         this.prevLow = other.prevLow;
         this.prevClose = other.prevClose;
         this.invADXPeriod = other.invADXPeriod;
         this.prevMinusDM = other.prevMinusDM;
         this.prevPlusDM = other.prevPlusDM;
         this.prevTR = other.prevTR;
         this.prevADX = other.prevADX;
         this.cur_outPlusDI = other.cur_outPlusDI;
         this.cur_outMinusDI = other.cur_outMinusDI;
         this.cur_outADX = other.cur_outADX;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(DmiOut)} still answers the previous value. Re-feed the bar when a
       * corrected value arrives, or call {@link #advance()} to count it and
       * carry on; two handles on one feed drift a bar apart if neither
       * happens.
       * This is the one place the streaming tier is stricter than
       * the batch API, which computes on whatever it is given: a handle
       * retains its state, so a single non-finite bar would poison every
       * later value it produces.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, which no re-feed clears: the
       * handle has run out of index domain and only a shorter history can
       * start a new one.
       */
      public void update( double inHigh, double inLow, double inClose, DmiOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("DMI update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("DMI update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("DMI update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         Core.dmiStepImpl(this, inHigh, inLow, inClose);
         this.outRangeCount++;
         out.plusDI = this.cur_outPlusDI;
         out.minusDI = this.cur_outMinusDI;
         out.adx = this.cur_outADX;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, double inClose, DmiOut out ) {
         requireArgument("DMI peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("DMI peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         DmiStream sp = this;
         double price;
         double tempReal;
         double diffP;
         double diffM;
         double minusSel;
         double plusSel;
         double minusDM1;
         double plusDM1;
         double plusDI;
         double minusDI;
         double heldMinusDM;
         double heldPlusDM;
         double heldTR;
         double cur_outADX;
         double cur_outMinusDI;
         double cur_outPlusDI;
         double prevADX = sp.prevADX;
         double prevClose = sp.prevClose;
         double prevHigh = sp.prevHigh;
         double prevLow = sp.prevLow;
         double prevMinusDM = sp.prevMinusDM;
         double prevPlusDM = sp.prevPlusDM;
         double prevTR = sp.prevTR;
         price = inHigh;
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow;
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * sp.kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * sp.kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_0;
         double range_0 = prevHigh - prevLow;
         double tmp_0 = Math.abs(prevHigh - prevClose);
         if( tmp_0 > range_0 ) {
            range_0 = tmp_0;
         }
         tmp_0 = Math.abs(prevLow - prevClose);
         if( tmp_0 > range_0 ) {
            range_0 = tmp_0;
         }
         _true_range_0 = range_0;
         tempReal = _true_range_0;
         heldTR = prevTR * sp.kept;
         prevTR = heldTR + tempReal;
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * sp.invADXPeriod);
         }
         plusDI = 0.0;
         minusDI = 0.0;
         if( prevTR >= 2.2250738585072014e-308 ) {
            plusDI = (100.0 * (prevPlusDM / prevTR));
            minusDI = (100.0 * (prevMinusDM / prevTR));
         }
         cur_outPlusDI = plusDI;
         cur_outMinusDI = minusDI;
         cur_outADX = prevADX;
         out.plusDI = cur_outPlusDI;
         out.minusDI = cur_outMinusDI;
         out.adx = cur_outADX;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( DmiOut out ) {
         requireArgument("DMI value", "out", out);
         out.plusDI = this.cur_outPlusDI;
         out.minusDI = this.cur_outMinusDI;
         out.adx = this.cur_outADX;
      }

      /**
       * An independent fork of this stream: both evolve separately from here
       * on. Buffers are copied and sub-streams cloned recursively.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public DmiStream clone() {
         return new DmiStream(this);
      }
   }

   /**
    * The outputs of one DMI bar, written by the stream into an object the
    * CALLER owns. Allocate one and reuse it: {@code update}, {@code peek}
    * and {@code value} overwrite its fields, so the sink itself costs
    * nothing per bar.
    *
    * <p><b>Its contents are only valid until the next call that writes it.</b>
    * It is a mutable buffer, not a reading: a reference kept past that call,
    * or one put in a collection, sees the value change underneath it. Copy the
    * fields out if the reading has to outlive the call.
    *
    * <p>Deliberately no {@code equals} or {@code hashCode}: a mutable type
    * with value equality breaks the {@code HashMap}/{@code HashSet}
    * invariant the moment a reused instance becomes a key. Compare the fields.
    */
   public static final class DmiOut {
      /** +DI, the strength of upward movement (0-100) */
      public double plusDI;
      /** -DI, the strength of downward movement (0-100) */
      public double minusDI;
      /** ADX, the strength of the trend in either direction (0-100) */
      public double adx;
   }
   private static void dmiStepImpl( DmiStream sp, double inHigh, double inLow, double inClose )
   {
      double price;
      double tempReal;
      double diffP;
      double diffM;
      double minusSel;
      double plusSel;
      double minusDM1;
      double plusDM1;
      double plusDI;
      double minusDI;
      double heldMinusDM;
      double heldPlusDM;
      double heldTR;
      price = inHigh;
      diffP = price - sp.prevHigh;
      /* Plus Delta */
      sp.prevHigh = price;
      price = inLow;
      diffM = sp.prevLow - price;
      /* Minus Delta */
      sp.prevLow = price;
      minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
      plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
      minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
      plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
      heldMinusDM = sp.prevMinusDM * sp.kept;
      sp.prevMinusDM = heldMinusDM + minusDM1;
      heldPlusDM = sp.prevPlusDM * sp.kept;
      sp.prevPlusDM = heldPlusDM + plusDM1;
      double _true_range_1;
      double range_1 = sp.prevHigh - sp.prevLow;
      double tmp_1 = Math.abs(sp.prevHigh - sp.prevClose);
      if( tmp_1 > range_1 ) {
         range_1 = tmp_1;
      }
      tmp_1 = Math.abs(sp.prevLow - sp.prevClose);
      if( tmp_1 > range_1 ) {
         range_1 = tmp_1;
      }
      _true_range_1 = range_1;
      tempReal = _true_range_1;
      heldTR = sp.prevTR * sp.kept;
      sp.prevTR = heldTR + tempReal;
      sp.prevClose = inClose;
      tempReal = sp.prevMinusDM + sp.prevPlusDM;
      if( tempReal >= 2.2250738585072014e-308 ) {
         tempReal = (100.0 * (Math.abs(sp.prevMinusDM - sp.prevPlusDM) / tempReal));
         sp.prevADX = (sp.prevADX - (sp.prevADX - tempReal) * sp.invADXPeriod);
      }
      plusDI = 0.0;
      minusDI = 0.0;
      if( sp.prevTR >= 2.2250738585072014e-308 ) {
         plusDI = (100.0 * (sp.prevPlusDM / sp.prevTR));
         minusDI = (100.0 * (sp.prevMinusDM / sp.prevTR));
      }
      sp.cur_outPlusDI = plusDI;
      sp.cur_outMinusDI = minusDI;
      sp.cur_outADX = sp.prevADX;
   }
   private RetCode dmiOpenImpl( DmiStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, int optInADXPeriod, MInteger outBegIdx, MInteger outNBElement, double outPlusDI[], double outMinusDI[], double outADX[], int outStride )
   {
      int today;
      int lookbackTotal;
      int outIdx;
      double prevHigh;
      double kept;
      double prevLow;
      double prevClose;
      double invADXPeriod;
      double prevMinusDM;
      double prevPlusDM;
      double prevTR;
      double price = 0;
      double tempReal = 0;
      double diffP = 0;
      double diffM = 0;
      double minusSel = 0;
      double plusSel = 0;
      double minusDM1 = 0;
      double plusDM1 = 0;
      double sumDX;
      double prevADX;
      double plusDI;
      double minusDI;
      double heldMinusDM = 0;
      double heldPlusDM = 0;
      double heldTR = 0;
      int i;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length || inClose.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInADXPeriod == Integer.MIN_VALUE ) {
         optInADXPeriod = 14;
      } else if( optInADXPeriod < 2 || optInADXPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* Every operation is the one ADX, PLUS_DI and MINUS_DI do, in their order: with
       * equal periods and sums started on the same bar, each output has their bits.
       */
      lookbackTotal = dmiLookback(optInTimePeriod, optInADXPeriod);
      /* Adjust startIdx to account for the lookback period. */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      prevMinusDM = 0.0;
      prevPlusDM = 0.0;
      prevTR = 0.0;
      invADXPeriod = 1.0 / (double)optInADXPeriod;
      kept = (double)(optInTimePeriod - 1) / (double)optInTimePeriod;
      today = startIdx - lookbackTotal;
      prevHigh = inHigh[today];
      prevLow = inLow[today];
      prevClose = inClose[today];
      i = optInTimePeriod - 1;
      while( i-- > 0 ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         /* Gate on the leg subtraction first, then on the sign: comparing diffM > diffP
          * directly, or testing the sign first, lets gcc thread the selects back into
          * branches. a-b > 0.0 is exactly a > b for any in-domain difference.
          */
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         prevMinusDM += minusDM1;
         prevPlusDM += plusDM1;
         double _true_range_2;
         double range_2 = prevHigh - prevLow;
         double tmp_2 = Math.abs(prevHigh - prevClose);
         if( tmp_2 > range_2 ) {
            range_2 = tmp_2;
         }
         tmp_2 = Math.abs(prevLow - prevClose);
         if( tmp_2 > range_2 ) {
            range_2 = tmp_2;
         }
         _true_range_2 = range_2;
         tempReal = _true_range_2;
         prevTR += tempReal;
         prevClose = inClose[today];
      }
      /* Add up the DX of the first ADX. */
      sumDX = 0.0;
      i = optInADXPeriod;
      while( i-- > 0 ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_3;
         double range_3 = prevHigh - prevLow;
         double tmp_3 = Math.abs(prevHigh - prevClose);
         if( tmp_3 > range_3 ) {
            range_3 = tmp_3;
         }
         tmp_3 = Math.abs(prevLow - prevClose);
         if( tmp_3 > range_3 ) {
            range_3 = tmp_3;
         }
         _true_range_3 = range_3;
         tempReal = _true_range_3;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = inClose[today];
         /* The true range cancels in the DX. The DM total carries the quote unit, so it
          * is tested against the smallest normal double: a fixed band would zero an
          * instrument quoted below it, and under that double the ratio is rounding noise.
          */
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            sumDX += (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
         }
      }
      /* Calculate the first ADX */
      prevADX = (sumDX / optInADXPeriod);
      /* Skip the unstable period */
      i = lookbackTotal - (optInTimePeriod + optInADXPeriod - 1);
      while( i-- > 0 ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_4;
         double range_4 = prevHigh - prevLow;
         double tmp_4 = Math.abs(prevHigh - prevClose);
         if( tmp_4 > range_4 ) {
            range_4 = tmp_4;
         }
         tmp_4 = Math.abs(prevLow - prevClose);
         if( tmp_4 > range_4 ) {
            range_4 = tmp_4;
         }
         _true_range_4 = range_4;
         tempReal = _true_range_4;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
         }
      }
      /* The true-range sum and the DM total go under the smallest normal double on
       * different bars of a flat run: the DI lines answer 0 there, ADX holds.
       */
      plusDI = 0.0;
      minusDI = 0.0;
      if( prevTR >= 2.2250738585072014e-308 ) {
         plusDI = (100.0 * (prevPlusDM / prevTR));
         minusDI = (100.0 * (prevMinusDM / prevTR));
      }
      outPlusDI[0 * outStride] = plusDI;
      outMinusDI[0 * outStride] = minusDI;
      outADX[0 * outStride] = prevADX;
      outIdx = 1;
      while( today < endIdx ) {
         today += 1;
         price = inHigh[today];
         diffP = price - prevHigh;
         /* Plus Delta */
         prevHigh = price;
         price = inLow[today];
         diffM = prevLow - price;
         /* Minus Delta */
         prevLow = price;
         minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
         plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
         minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
         plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
         heldMinusDM = prevMinusDM * kept;
         prevMinusDM = heldMinusDM + minusDM1;
         heldPlusDM = prevPlusDM * kept;
         prevPlusDM = heldPlusDM + plusDM1;
         double _true_range_5;
         double range_5 = prevHigh - prevLow;
         double tmp_5 = Math.abs(prevHigh - prevClose);
         if( tmp_5 > range_5 ) {
            range_5 = tmp_5;
         }
         tmp_5 = Math.abs(prevLow - prevClose);
         if( tmp_5 > range_5 ) {
            range_5 = tmp_5;
         }
         _true_range_5 = range_5;
         tempReal = _true_range_5;
         heldTR = prevTR * kept;
         prevTR = heldTR + tempReal;
         prevClose = inClose[today];
         tempReal = prevMinusDM + prevPlusDM;
         if( tempReal >= 2.2250738585072014e-308 ) {
            tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
            prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
         }
         plusDI = 0.0;
         minusDI = 0.0;
         if( prevTR >= 2.2250738585072014e-308 ) {
            plusDI = (100.0 * (prevPlusDM / prevTR));
            minusDI = (100.0 * (prevMinusDM / prevTR));
         }
         outPlusDI[outIdx * outStride] = plusDI;
         outMinusDI[outIdx * outStride] = minusDI;
         outADX[outIdx * outStride] = prevADX;
         outIdx += 1;
      }
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      sp.prevHigh = prevHigh;
      sp.kept = kept;
      sp.prevLow = prevLow;
      sp.prevClose = prevClose;
      sp.invADXPeriod = invADXPeriod;
      sp.prevMinusDM = prevMinusDM;
      sp.prevPlusDM = prevPlusDM;
      sp.prevTR = prevTR;
      sp.prevADX = prevADX;
      sp.cur_outPlusDI = outPlusDI[(outNBElement.value - 1) * outStride];
      sp.cur_outMinusDI = outMinusDI[(outNBElement.value - 1) * outStride];
      sp.cur_outADX = outADX[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* dmiOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   DmiStream dmiOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, int optInADXPeriod, MInteger outBegIdx, MInteger outNBElement, double outPlusDI[], double outMinusDI[], double outADX[] )
   {
      DmiStream sp = new DmiStream();
      RetCode retCode = dmiOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DMI openAndFill", inHigh.length, startIdx, dmiLookback(optInTimePeriod, optInADXPeriod));
      }
      throw streamFailure("DMI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind dmiOpen (composition seam). */
   DmiStream dmiOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, int optInADXPeriod )
   {
      DmiStream sp = new DmiStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outPlusDI = new double[1];
      double[] sink_outMinusDI = new double[1];
      double[] sink_outADX = new double[1];
      RetCode retCode = dmiOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, sink_outPlusDI, sink_outMinusDI, sink_outADX, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DMI open", inHigh.length, startIdx, dmiLookback(optInTimePeriod, optInADXPeriod));
      }
      throw streamFailure("DMI open", retCode);
   }
   /**
    * Open a live DMI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#dmi} at that bar.
    * <p>The history must hold at least {@code dmiLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public DmiStream dmiOpen( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, int optInADXPeriod )
   {
      requireArgument("DMI open", "inHigh", inHigh);
      requireHistory("DMI open", inHigh.length);
      requireArgument("DMI open", "inLow", inLow);
      requireArgument("DMI open", "inClose", inClose);
      requireHistoryLength("DMI open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("DMI open", "inClose", inClose.length, inHigh.length);
      return dmiOpenInternal(inHigh, inLow, inClose, 0, optInTimePeriod, optInADXPeriod);
   }
   /**
    * {@link Core#dmiOpen} that also fills the output array(s) bit-identically
    * to {@link Core#dmi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link DmiStream#outRange()}.
    */
   public DmiStream dmiOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, int optInADXPeriod, double outPlusDI[], double outMinusDI[], double outADX[] )
   {
      requireArgument("DMI openAndFill", "inHigh", inHigh);
      requireHistory("DMI openAndFill", inHigh.length);
      requireArgument("DMI openAndFill", "inLow", inLow);
      requireArgument("DMI openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("DMI openAndFill", inHigh.length, dmiLookback(optInTimePeriod, optInADXPeriod));
      requireHistoryLength("DMI openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("DMI openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("DMI openAndFill", "outPlusDI", outPlusDI, guardOutLen);
      requireLength("DMI openAndFill", "outMinusDI", outMinusDI, guardOutLen);
      requireLength("DMI openAndFill", "outADX", outADX, guardOutLen);
      if( outPlusDI == inHigh || outPlusDI == inLow || outPlusDI == inClose || outPlusDI == outMinusDI || outPlusDI == outADX || outMinusDI == inHigh || outMinusDI == inLow || outMinusDI == inClose || outMinusDI == outADX || outADX == inHigh || outADX == inLow || outADX == inClose ) {
         throw streamFailure("DMI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return dmiOpenAndFillInternal(inHigh, inLow, inClose, 0, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX);
   }
