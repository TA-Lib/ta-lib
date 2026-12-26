/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090526 KL     First version (issue #342).
 *  090326 MF     Drop optInLag; the window ends at the current bar.
 *  122326 MF,CC  Batch runs the block scan of MIDPRICE, except in Go and
 *                TypeScript.
 */

   /**
    * Number of leading input bars {@link Core#donchian} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the extrema window (default 20;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int donchianLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#donchian}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the extrema window (default 20;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int donchianDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( donchianLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode donchianImpl( int startIdx,
                         int endIdx,
                         double inHigh[],
                         double inLow[],
                         int optInTimePeriod,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outRealUpperBand[],
                         double outRealMiddleBand[],
                         double outRealLowerBand[] )
   {
      double[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      double[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      double[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      double[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      double lowest;
      double highest;
      double tmpLow;
      double tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int today;
      int i;
      int blockStart;
      int nAvail;
      int nbSuffix;
      int m;
      int blockNext;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      /* Donchian Channels over the optInTimePeriod bars ending at the current
       * bar:
       *
       *    Upper  = Highest High of the window
       *    Lower  = Lowest  Low  of the window
       *    Middle = (Upper + Lower) / 2
       *
       * The window includes the current bar, matching every other library and
       * charting platform. A breakout rule compares the current bar against the
       * PREVIOUS bar's band, which is where the one-bar offset belongs.
       *
       * Upper/Middle/Lower are bit-identical to MAX(high,N)/MIDPRICE(N)/MIN(low,N).
       */
      /* Identify the minimum number of price bar needed
       * to identify at least one output over the specified
       * period.
       */
      nbInitialElementNeeded = optInTimePeriod - 1;
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Proceed with the calculation for the requested range.
       * Same block scan as MIDPRICE: every scratch array holds copies, so input
       * and output may alias.
       */
      outIdx = 0;
      today = startIdx;
      /* A short window, or one bar, costs less rescanned. */
      if( optInTimePeriod < 5 || startIdx == endIdx ) {
         while( today <= endIdx ) {
            i = today;
            highest = inHigh[i];
            lowest = inLow[i];
            while( i > today - nbInitialElementNeeded ) {
               i -= 1;
               tmpHigh = inHigh[i];
               if( tmpHigh > highest ) {
                  highest = tmpHigh;
               }
               tmpLow = inLow[i];
               if( tmpLow < lowest ) {
                  lowest = tmpLow;
               }
            }
            outRealUpperBand[outIdx] = highest;
            outRealLowerBand[outIdx] = lowest;
            outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
            outIdx += 1;
            today += 1;
         }
         outBegIdx.value = startIdx;
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      /* A suffix is read by a later bar of the block only: a call of few bars
       * needs few, and no allocation.
       */
      nbSuffix = endIdx - startIdx;
      if( nbSuffix > nbInitialElementNeeded ) {
         nbSuffix = nbInitialElementNeeded;
      }
      if( keyable(inHigh, startIdx - donchianLookback(optInTimePeriod), endIdx) && keyable(inLow, startIdx - donchianLookback(optInTimePeriod), endIdx) ) {
         return donchianKeyedImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      }
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new double[nbSuffix + 1];
      maxIdx_sufHighest = (nbSuffix + 1)-1;
      sufHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new double[nbSuffix + 1];
      maxIdx_preHighest = (nbSuffix + 1)-1;
      preHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new double[nbSuffix + 1];
      maxIdx_sufLowest = (nbSuffix + 1)-1;
      sufLowest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new double[nbSuffix + 1];
      maxIdx_preLowest = (nbSuffix + 1)-1;
      preLowest_Idx = 0;
      blockStart = startIdx - nbInitialElementNeeded;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = inHigh[i];
         lowest = inLow[i];
         nbSuffix = endIdx - today;
         if( nbSuffix > nbInitialElementNeeded ) {
            nbSuffix = nbInitialElementNeeded;
         }
         while( i > blockStart + nbSuffix ) {
            i -= 1;
            tmpHigh = inHigh[i];
            if( tmpHigh > highest ) {
               highest = tmpHigh;
            }
            tmpLow = inLow[i];
            if( tmpLow < lowest ) {
               lowest = tmpLow;
            }
         }
         sufHighest[nbSuffix] = highest;
         sufLowest[nbSuffix] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = inHigh[i];
            if( tmpHigh > highest ) {
               highest = tmpHigh;
            }
            tmpLow = inLow[i];
            if( tmpLow < lowest ) {
               lowest = tmpLow;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outRealUpperBand[outIdx] = highest;
         outRealLowerBand[outIdx] = lowest;
         outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
         outIdx += 1;
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = inHigh[blockNext];
            lowest = inLow[blockNext];
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = inHigh[blockNext + i];
               if( tmpHigh > highest ) {
                  highest = tmpHigh;
               }
               tmpLow = inLow[blockNext + i];
               if( tmpLow < lowest ) {
                  lowest = tmpLow;
               }
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               if( preHighest[m - 1] > highest ) {
                  highest = preHighest[m - 1];
               }
               lowest = sufLowest[m];
               if( preLowest[m - 1] < lowest ) {
                  lowest = preLowest[m - 1];
               }
               outRealUpperBand[outIdx] = highest;
               outRealLowerBand[outIdx] = lowest;
               outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
               outIdx += 1;
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInTimePeriod;
      }
      /* Keep the outBegIdx relative to the
       * caller input before returning.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /* Exact only where keyable() held for every scanned input over [startIdx - lookback, endIdx]. */
   RetCode donchianKeyedImpl( int startIdx,
                              int endIdx,
                              double inHigh[],
                              double inLow[],
                              int optInTimePeriod,
                              MInteger outBegIdx,
                              MInteger outNBElement,
                              double outRealUpperBand[],
                              double outRealMiddleBand[],
                              double outRealLowerBand[] )
   {
      long[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      long[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      long[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      long[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      long lowest;
      long highest;
      long tmpLow;
      long tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int today;
      int i;
      int blockStart;
      int nAvail;
      int nbSuffix;
      int m;
      int blockNext;
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      if( optInTimePeriod < 5 || startIdx == endIdx ) {
         while( today <= endIdx ) {
            i = today;
            highest = Double.doubleToRawLongBits(inHigh[i]);
            lowest = Double.doubleToRawLongBits(inLow[i]);
            while( i > today - nbInitialElementNeeded ) {
               i -= 1;
               tmpHigh = Double.doubleToRawLongBits(inHigh[i]);
               highest = keyMax(highest, tmpHigh);
               tmpLow = Double.doubleToRawLongBits(inLow[i]);
               lowest = keyMin(lowest, tmpLow);
            }
            outRealUpperBand[outIdx] = Double.longBitsToDouble(highest);
            outRealLowerBand[outIdx] = Double.longBitsToDouble(lowest);
            outRealMiddleBand[outIdx] = (Double.longBitsToDouble(highest) + Double.longBitsToDouble(lowest)) / 2.0;
            outIdx += 1;
            today += 1;
         }
         outBegIdx.value = startIdx;
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      nbSuffix = endIdx - startIdx;
      if( nbSuffix > nbInitialElementNeeded ) {
         nbSuffix = nbInitialElementNeeded;
      }
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new long[nbSuffix + 1];
      maxIdx_sufHighest = (nbSuffix + 1)-1;
      sufHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new long[nbSuffix + 1];
      maxIdx_preHighest = (nbSuffix + 1)-1;
      preHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new long[nbSuffix + 1];
      maxIdx_sufLowest = (nbSuffix + 1)-1;
      sufLowest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new long[nbSuffix + 1];
      maxIdx_preLowest = (nbSuffix + 1)-1;
      preLowest_Idx = 0;
      blockStart = startIdx - nbInitialElementNeeded;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = Double.doubleToRawLongBits(inHigh[i]);
         lowest = Double.doubleToRawLongBits(inLow[i]);
         nbSuffix = endIdx - today;
         if( nbSuffix > nbInitialElementNeeded ) {
            nbSuffix = nbInitialElementNeeded;
         }
         while( i > blockStart + nbSuffix ) {
            i -= 1;
            tmpHigh = Double.doubleToRawLongBits(inHigh[i]);
            highest = keyMax(highest, tmpHigh);
            tmpLow = Double.doubleToRawLongBits(inLow[i]);
            lowest = keyMin(lowest, tmpLow);
         }
         sufHighest[nbSuffix] = highest;
         sufLowest[nbSuffix] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = Double.doubleToRawLongBits(inHigh[i]);
            highest = keyMax(highest, tmpHigh);
            tmpLow = Double.doubleToRawLongBits(inLow[i]);
            lowest = keyMin(lowest, tmpLow);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outRealUpperBand[outIdx] = Double.longBitsToDouble(highest);
         outRealLowerBand[outIdx] = Double.longBitsToDouble(lowest);
         outRealMiddleBand[outIdx] = (Double.longBitsToDouble(highest) + Double.longBitsToDouble(lowest)) / 2.0;
         outIdx += 1;
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = Double.doubleToRawLongBits(inHigh[blockNext]);
            lowest = Double.doubleToRawLongBits(inLow[blockNext]);
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = Double.doubleToRawLongBits(inHigh[blockNext + i]);
               highest = keyMax(highest, tmpHigh);
               tmpLow = Double.doubleToRawLongBits(inLow[blockNext + i]);
               lowest = keyMin(lowest, tmpLow);
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               highest = keyMax(highest, preHighest[m - 1]);
               lowest = sufLowest[m];
               lowest = keyMin(lowest, preLowest[m - 1]);
               outRealUpperBand[outIdx] = Double.longBitsToDouble(highest);
               outRealLowerBand[outIdx] = Double.longBitsToDouble(lowest);
               outRealMiddleBand[outIdx] = (Double.longBitsToDouble(highest) + Double.longBitsToDouble(lowest)) / 2.0;
               outIdx += 1;
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInTimePeriod;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode donchianImpl( int startIdx,
                         int endIdx,
                         float inHigh[],
                         float inLow[],
                         int optInTimePeriod,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outRealUpperBand[],
                         double outRealMiddleBand[],
                         double outRealLowerBand[] )
   {
      double[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      double[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      double[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      double[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      double lowest;
      double highest;
      double tmpLow;
      double tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int today;
      int i;
      int blockStart;
      int nAvail;
      int nbSuffix;
      int m;
      int blockNext;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      if( optInTimePeriod < 5 || startIdx == endIdx ) {
         while( today <= endIdx ) {
            i = today;
            highest = (double)inHigh[i];
            lowest = (double)inLow[i];
            while( i > today - nbInitialElementNeeded ) {
               i -= 1;
               tmpHigh = (double)inHigh[i];
               if( tmpHigh > highest ) {
                  highest = tmpHigh;
               }
               tmpLow = (double)inLow[i];
               if( tmpLow < lowest ) {
                  lowest = tmpLow;
               }
            }
            outRealUpperBand[outIdx] = highest;
            outRealLowerBand[outIdx] = lowest;
            outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
            outIdx += 1;
            today += 1;
         }
         outBegIdx.value = startIdx;
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      nbSuffix = endIdx - startIdx;
      if( nbSuffix > nbInitialElementNeeded ) {
         nbSuffix = nbInitialElementNeeded;
      }
      if( keyable(inHigh, startIdx - donchianLookback(optInTimePeriod), endIdx) && keyable(inLow, startIdx - donchianLookback(optInTimePeriod), endIdx) ) {
         return donchianKeyedImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      }
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new double[nbSuffix + 1];
      maxIdx_sufHighest = (nbSuffix + 1)-1;
      sufHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new double[nbSuffix + 1];
      maxIdx_preHighest = (nbSuffix + 1)-1;
      preHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new double[nbSuffix + 1];
      maxIdx_sufLowest = (nbSuffix + 1)-1;
      sufLowest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new double[nbSuffix + 1];
      maxIdx_preLowest = (nbSuffix + 1)-1;
      preLowest_Idx = 0;
      blockStart = startIdx - nbInitialElementNeeded;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = (double)inHigh[i];
         lowest = (double)inLow[i];
         nbSuffix = endIdx - today;
         if( nbSuffix > nbInitialElementNeeded ) {
            nbSuffix = nbInitialElementNeeded;
         }
         while( i > blockStart + nbSuffix ) {
            i -= 1;
            tmpHigh = (double)inHigh[i];
            if( tmpHigh > highest ) {
               highest = tmpHigh;
            }
            tmpLow = (double)inLow[i];
            if( tmpLow < lowest ) {
               lowest = tmpLow;
            }
         }
         sufHighest[nbSuffix] = highest;
         sufLowest[nbSuffix] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = (double)inHigh[i];
            if( tmpHigh > highest ) {
               highest = tmpHigh;
            }
            tmpLow = (double)inLow[i];
            if( tmpLow < lowest ) {
               lowest = tmpLow;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outRealUpperBand[outIdx] = highest;
         outRealLowerBand[outIdx] = lowest;
         outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
         outIdx += 1;
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = (double)inHigh[blockNext];
            lowest = (double)inLow[blockNext];
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = (double)inHigh[blockNext + i];
               if( tmpHigh > highest ) {
                  highest = tmpHigh;
               }
               tmpLow = (double)inLow[blockNext + i];
               if( tmpLow < lowest ) {
                  lowest = tmpLow;
               }
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               if( preHighest[m - 1] > highest ) {
                  highest = preHighest[m - 1];
               }
               lowest = sufLowest[m];
               if( preLowest[m - 1] < lowest ) {
                  lowest = preLowest[m - 1];
               }
               outRealUpperBand[outIdx] = highest;
               outRealLowerBand[outIdx] = lowest;
               outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
               outIdx += 1;
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInTimePeriod;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /* Exact only where keyable() held for every scanned input over [startIdx - lookback, endIdx]. */
   RetCode donchianKeyedImpl( int startIdx,
                              int endIdx,
                              float inHigh[],
                              float inLow[],
                              int optInTimePeriod,
                              MInteger outBegIdx,
                              MInteger outNBElement,
                              double outRealUpperBand[],
                              double outRealMiddleBand[],
                              double outRealLowerBand[] )
   {
      long[] sufHighest;
      int sufHighest_Idx = 0;
      int maxIdx_sufHighest;
      long[] preHighest;
      int preHighest_Idx = 0;
      int maxIdx_preHighest;
      long[] sufLowest;
      int sufLowest_Idx = 0;
      int maxIdx_sufLowest;
      long[] preLowest;
      int preLowest_Idx = 0;
      int maxIdx_preLowest;
      long lowest;
      long highest;
      long tmpLow;
      long tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int today;
      int i;
      int blockStart;
      int nAvail;
      int nbSuffix;
      int m;
      int blockNext;
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      if( optInTimePeriod < 5 || startIdx == endIdx ) {
         while( today <= endIdx ) {
            i = today;
            highest = Double.doubleToRawLongBits((double)inHigh[i]);
            lowest = Double.doubleToRawLongBits((double)inLow[i]);
            while( i > today - nbInitialElementNeeded ) {
               i -= 1;
               tmpHigh = Double.doubleToRawLongBits((double)inHigh[i]);
               highest = keyMax(highest, tmpHigh);
               tmpLow = Double.doubleToRawLongBits((double)inLow[i]);
               lowest = keyMin(lowest, tmpLow);
            }
            outRealUpperBand[outIdx] = Double.longBitsToDouble(highest);
            outRealLowerBand[outIdx] = Double.longBitsToDouble(lowest);
            outRealMiddleBand[outIdx] = (Double.longBitsToDouble(highest) + Double.longBitsToDouble(lowest)) / 2.0;
            outIdx += 1;
            today += 1;
         }
         outBegIdx.value = startIdx;
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      nbSuffix = endIdx - startIdx;
      if( nbSuffix > nbInitialElementNeeded ) {
         nbSuffix = nbInitialElementNeeded;
      }
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new long[nbSuffix + 1];
      maxIdx_sufHighest = (nbSuffix + 1)-1;
      sufHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new long[nbSuffix + 1];
      maxIdx_preHighest = (nbSuffix + 1)-1;
      preHighest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new long[nbSuffix + 1];
      maxIdx_sufLowest = (nbSuffix + 1)-1;
      sufLowest_Idx = 0;
      if( nbSuffix + 1 < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new long[nbSuffix + 1];
      maxIdx_preLowest = (nbSuffix + 1)-1;
      preLowest_Idx = 0;
      blockStart = startIdx - nbInitialElementNeeded;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = Double.doubleToRawLongBits((double)inHigh[i]);
         lowest = Double.doubleToRawLongBits((double)inLow[i]);
         nbSuffix = endIdx - today;
         if( nbSuffix > nbInitialElementNeeded ) {
            nbSuffix = nbInitialElementNeeded;
         }
         while( i > blockStart + nbSuffix ) {
            i -= 1;
            tmpHigh = Double.doubleToRawLongBits((double)inHigh[i]);
            highest = keyMax(highest, tmpHigh);
            tmpLow = Double.doubleToRawLongBits((double)inLow[i]);
            lowest = keyMin(lowest, tmpLow);
         }
         sufHighest[nbSuffix] = highest;
         sufLowest[nbSuffix] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = Double.doubleToRawLongBits((double)inHigh[i]);
            highest = keyMax(highest, tmpHigh);
            tmpLow = Double.doubleToRawLongBits((double)inLow[i]);
            lowest = keyMin(lowest, tmpLow);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outRealUpperBand[outIdx] = Double.longBitsToDouble(highest);
         outRealLowerBand[outIdx] = Double.longBitsToDouble(lowest);
         outRealMiddleBand[outIdx] = (Double.longBitsToDouble(highest) + Double.longBitsToDouble(lowest)) / 2.0;
         outIdx += 1;
         today += 1;
         if( today <= endIdx ) {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = Double.doubleToRawLongBits((double)inHigh[blockNext]);
            lowest = Double.doubleToRawLongBits((double)inLow[blockNext]);
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = Double.doubleToRawLongBits((double)inHigh[blockNext + i]);
               highest = keyMax(highest, tmpHigh);
               tmpLow = Double.doubleToRawLongBits((double)inLow[blockNext + i]);
               lowest = keyMin(lowest, tmpLow);
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            m = 1;
            while( m <= nAvail ) {
               highest = sufHighest[m];
               highest = keyMax(highest, preHighest[m - 1]);
               lowest = sufLowest[m];
               lowest = keyMin(lowest, preLowest[m - 1]);
               outRealUpperBand[outIdx] = Double.longBitsToDouble(highest);
               outRealLowerBand[outIdx] = Double.longBitsToDouble(lowest);
               outRealMiddleBand[outIdx] = (Double.longBitsToDouble(highest) + Double.longBitsToDouble(lowest)) / 2.0;
               outIdx += 1;
               m += 1;
            }
            today = today + nAvail;
         }
         blockStart = blockStart + optInTimePeriod;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Donchian Channels: three overlap lines built from rolling price extrema.
    * The upper band is the highest high and the lower band the lowest low over
    * the period; the middle line is their midpoint. Richard Donchian's original
    * four-week rule — generally credited as the first published systematic
    * trend-following system — buys a break above the high of the preceding
    * weeks and sells a break below their low.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/donchian">ta-lib.org/functions/donchian</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The window includes the current bar, matching TradingView ({@code ta.highest}/{@code ta.lowest}), NinjaTrader, ta4j, pandas-ta and every other library that ships Donchian Channels.</li>
    * <li>A breakout rule compares the current bar against the <b>previous</b> bar's band — {@code High[t] &gt; Upper[t-1]} — which is where the one-bar offset belongs. Reading {@code Upper[t]} against {@code High[t]} can never signal, because {@code High[t]} is inside the window that produced it.</li>
    * <li>Upper, Middle and Lower are bit-identical to {@code MAX(high, N)}, {@code MIDPRICE(N)} and {@code MIN(low, N)}. DONCHIAN computes all three in one pass under the name users look for.</li>
    * <li>The middle line is the channel midpoint, not a moving average of price.</li>
    * <li>No smoothing or recursion is involved, so there is no unstable period: outputs are exact from the first bar.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#donchianLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInTimePeriod Number of bars in the extrema window (default 20;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outRealUpperBand Highest high of the window. Must hold at least
    *        {@code endIdx - max(startIdx, donchianLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outRealMiddleBand Midpoint of the upper and lower bands. Must hold
    *        at least {@code endIdx - max(startIdx, donchianLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
    * @param outRealLowerBand Lowest low of the window. Must hold at least
    *        {@code endIdx - max(startIdx, donchianLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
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
    * @see Core#max
    * @see Core#min
    * @see Core#midprice
    * @see Core#kc
    */
   public OutRange donchian( int startIdx,
                             int endIdx,
                             double inHigh[],
                             double inLow[],
                             int optInTimePeriod,
                             double outRealUpperBand[],
                             double outRealMiddleBand[],
                             double outRealLowerBand[] )
   {
      requireIndexRange("DONCHIAN", startIdx, endIdx);
      int guardStart = clampedStart("DONCHIAN", startIdx, donchianLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DONCHIAN", "inHigh", inHigh, guardInLen);
      requireLength("DONCHIAN", "inLow", inLow, guardInLen);
      requireLength("DONCHIAN", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("DONCHIAN", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("DONCHIAN", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = donchianImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DONCHIAN", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Donchian Channels: three overlap lines built from rolling price extrema.
    * The upper band is the highest high and the lower band the lowest low over
    * the period; the middle line is their midpoint. Richard Donchian's original
    * four-week rule — generally credited as the first published systematic
    * trend-following system — buys a break above the high of the preceding
    * weeks and sells a break below their low.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/donchian">ta-lib.org/functions/donchian</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The window includes the current bar, matching TradingView ({@code ta.highest}/{@code ta.lowest}), NinjaTrader, ta4j, pandas-ta and every other library that ships Donchian Channels.</li>
    * <li>A breakout rule compares the current bar against the <b>previous</b> bar's band — {@code High[t] &gt; Upper[t-1]} — which is where the one-bar offset belongs. Reading {@code Upper[t]} against {@code High[t]} can never signal, because {@code High[t]} is inside the window that produced it.</li>
    * <li>Upper, Middle and Lower are bit-identical to {@code MAX(high, N)}, {@code MIDPRICE(N)} and {@code MIN(low, N)}. DONCHIAN computes all three in one pass under the name users look for.</li>
    * <li>The middle line is the channel midpoint, not a moving average of price.</li>
    * <li>No smoothing or recursion is involved, so there is no unstable period: outputs are exact from the first bar.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#donchianLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param optInTimePeriod Number of bars in the extrema window (default 20;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outRealUpperBand Highest high of the window. Must hold at least
    *        {@code endIdx - max(startIdx, donchianLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outRealMiddleBand Midpoint of the upper and lower bands. Must hold
    *        at least {@code endIdx - max(startIdx, donchianLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
    * @param outRealLowerBand Lowest low of the window. Must hold at least
    *        {@code endIdx - max(startIdx, donchianLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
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
    * @see Core#max
    * @see Core#min
    * @see Core#midprice
    * @see Core#kc
    */
   public OutRange donchian( int startIdx,
                             int endIdx,
                             float inHigh[],
                             float inLow[],
                             int optInTimePeriod,
                             double outRealUpperBand[],
                             double outRealMiddleBand[],
                             double outRealLowerBand[] )
   {
      requireIndexRange("DONCHIAN", startIdx, endIdx);
      int guardStart = clampedStart("DONCHIAN", startIdx, donchianLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("DONCHIAN", "inHigh", inHigh, guardInLen);
      requireLength("DONCHIAN", "inLow", inLow, guardInLen);
      requireLength("DONCHIAN", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("DONCHIAN", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("DONCHIAN", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = donchianImpl(startIdx, endIdx, inHigh, inLow, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("DONCHIAN", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using donchian_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live DONCHIAN stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#donchian} over the same series.
    * Open with {@link Core#donchianOpen}; there is no close — the handle is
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
   public static final class DonchianStream {
      private double lowest;
      private double highest;
      private int trailingIdx;
      private int lowestIdx;
      private int highestIdx;
      private int i;
      private int today;
      private int xMask;
      private double[] x_inHigh;
      private double[] x_inLow;
      private double cur_outRealUpperBand;
      private double cur_outRealMiddleBand;
      private double cur_outRealLowerBand;
      private int outRangeBegIdx;
      private int outRangeCount;

      private DonchianStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#donchian} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(DonchianOut)} keeps answering the previous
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
            throw failure("DONCHIAN advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private DonchianStream( DonchianStream other ) {
         this.lowest = other.lowest;
         this.highest = other.highest;
         this.trailingIdx = other.trailingIdx;
         this.lowestIdx = other.lowestIdx;
         this.highestIdx = other.highestIdx;
         this.i = other.i;
         this.today = other.today;
         this.xMask = other.xMask;
         this.x_inHigh = other.x_inHigh.clone();
         this.x_inLow = other.x_inLow.clone();
         this.cur_outRealUpperBand = other.cur_outRealUpperBand;
         this.cur_outRealMiddleBand = other.cur_outRealMiddleBand;
         this.cur_outRealLowerBand = other.cur_outRealLowerBand;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(DonchianOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, DonchianOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("DONCHIAN update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("DONCHIAN update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("DONCHIAN update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         Core.donchianStepImpl(this, inHigh, inLow);
         this.outRangeCount++;
         out.realUpperBand = this.cur_outRealUpperBand;
         out.realMiddleBand = this.cur_outRealMiddleBand;
         out.realLowerBand = this.cur_outRealLowerBand;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, DonchianOut out ) {
         requireArgument("DONCHIAN peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("DONCHIAN peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         DonchianStream sp = this;
         double tmpLow;
         double tmpHigh;
         double cur_outRealLowerBand;
         double cur_outRealMiddleBand;
         double cur_outRealUpperBand;
         double highest = sp.highest;
         int highestIdx = sp.highestIdx;
         double lowest = sp.lowest;
         int lowestIdx = sp.lowestIdx;
         int pkSlot0;
         double pkVal0;
         double pkVal1;
         pkSlot0 = sp.today & sp.xMask;
         pkVal0 = inHigh;
         pkVal1 = inLow;
         tmpHigh = pkVal0;
         tmpLow = pkVal1;
         if( highestIdx < sp.trailingIdx ) {
            highest = Core.donchianPeekArmHighest(sp, inHigh, inLow);
         } else if( tmpHigh >= highest ) {
            highest = tmpHigh;
         }
         if( lowestIdx < sp.trailingIdx ) {
            lowest = Core.donchianPeekArmLowest(sp, inHigh, inLow);
         } else if( tmpLow <= lowest ) {
            lowest = tmpLow;
         }
         cur_outRealUpperBand = highest;
         cur_outRealLowerBand = lowest;
         cur_outRealMiddleBand = (highest + lowest) / 2.0;
         out.realUpperBand = cur_outRealUpperBand;
         out.realMiddleBand = cur_outRealMiddleBand;
         out.realLowerBand = cur_outRealLowerBand;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( DonchianOut out ) {
         requireArgument("DONCHIAN value", "out", out);
         out.realUpperBand = this.cur_outRealUpperBand;
         out.realMiddleBand = this.cur_outRealMiddleBand;
         out.realLowerBand = this.cur_outRealLowerBand;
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
      public DonchianStream clone() {
         return new DonchianStream(this);
      }
   }

   /**
    * The outputs of one DONCHIAN bar, written by the stream into an object the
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
   public static final class DonchianOut {
      /** Highest high of the window. */
      public double realUpperBand;
      /** Midpoint of the upper and lower bands. */
      public double realMiddleBand;
      /** Lowest low of the window. */
      public double realLowerBand;
   }
   /* Apart from peek for C2: a rescan inside it takes registers from every call. */
   private static double donchianPeekArmHighest( DonchianStream sp, double inHigh, double inLow )
   {
      double tmpHigh;
      double highest;
      int highestIdx;
      int i;
      int pkSlot0;
      double pkVal0;
      pkSlot0 = sp.today & sp.xMask;
      pkVal0 = inHigh;
      tmpHigh = pkVal0;
      highestIdx = sp.trailingIdx;
      highest = ((highestIdx & sp.xMask) != pkSlot0) ? sp.x_inHigh[highestIdx & sp.xMask] : pkVal0;
      i = highestIdx;
      while( ++i < sp.today ) {
         tmpHigh = sp.x_inHigh[i & sp.xMask];
         if( tmpHigh > highest ) {
            highestIdx = i;
            highest = tmpHigh;
         }
      }
      if( i <= sp.today ) {
         tmpHigh = pkVal0;
         if( tmpHigh > highest ) {
            highest = tmpHigh;
         }
      }
      return highest;
   }
   /* Apart from peek for C2: a rescan inside it takes registers from every call. */
   private static double donchianPeekArmLowest( DonchianStream sp, double inHigh, double inLow )
   {
      double tmpLow;
      int i;
      double lowest;
      int lowestIdx;
      int pkSlot0;
      double pkVal1;
      pkSlot0 = sp.today & sp.xMask;
      pkVal1 = inLow;
      tmpLow = pkVal1;
      lowestIdx = sp.trailingIdx;
      lowest = ((lowestIdx & sp.xMask) != pkSlot0) ? sp.x_inLow[lowestIdx & sp.xMask] : pkVal1;
      i = lowestIdx;
      while( ++i < sp.today ) {
         tmpLow = sp.x_inLow[i & sp.xMask];
         if( tmpLow < lowest ) {
            lowestIdx = i;
            lowest = tmpLow;
         }
      }
      if( i <= sp.today ) {
         tmpLow = pkVal1;
         if( tmpLow < lowest ) {
            lowest = tmpLow;
         }
      }
      return lowest;
   }
   private static void donchianStepImpl( DonchianStream sp, double inHigh, double inLow )
   {
      double tmpLow;
      double tmpHigh;
      sp.x_inHigh[sp.today & sp.xMask] = inHigh;
      sp.x_inLow[sp.today & sp.xMask] = inLow;
      tmpHigh = sp.x_inHigh[sp.today & sp.xMask];
      tmpLow = sp.x_inLow[sp.today & sp.xMask];
      if( sp.highestIdx < sp.trailingIdx ) {
         sp.highestIdx = sp.trailingIdx;
         sp.highest = sp.x_inHigh[sp.highestIdx & sp.xMask];
         sp.i = sp.highestIdx;
         while( ++sp.i <= sp.today ) {
            tmpHigh = sp.x_inHigh[sp.i & sp.xMask];
            if( tmpHigh > sp.highest ) {
               sp.highestIdx = sp.i;
               sp.highest = tmpHigh;
            }
         }
      } else if( tmpHigh >= sp.highest ) {
         sp.highestIdx = sp.today;
         sp.highest = tmpHigh;
      }
      if( sp.lowestIdx < sp.trailingIdx ) {
         sp.lowestIdx = sp.trailingIdx;
         sp.lowest = sp.x_inLow[sp.lowestIdx & sp.xMask];
         sp.i = sp.lowestIdx;
         while( ++sp.i <= sp.today ) {
            tmpLow = sp.x_inLow[sp.i & sp.xMask];
            if( tmpLow < sp.lowest ) {
               sp.lowestIdx = sp.i;
               sp.lowest = tmpLow;
            }
         }
      } else if( tmpLow <= sp.lowest ) {
         sp.lowestIdx = sp.today;
         sp.lowest = tmpLow;
      }
      sp.cur_outRealUpperBand = sp.highest;
      sp.cur_outRealLowerBand = sp.lowest;
      sp.cur_outRealMiddleBand = (sp.highest + sp.lowest) / 2.0;
      sp.trailingIdx += 1;
      sp.today += 1;
   }
   private RetCode donchianOpenImpl( DonchianStream sp, double inHigh[], double inLow[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[], int outStride )
   {
      double lowest;
      double highest;
      double tmpLow = 0;
      double tmpHigh = 0;
      int outIdx;
      int nbInitialElementNeeded;
      int trailingIdx;
      int lowestIdx;
      int highestIdx;
      int today;
      int i = 0;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      nbInitialElementNeeded = optInTimePeriod - 1;
      if( startIdx < nbInitialElementNeeded ) {
         startIdx = nbInitialElementNeeded;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      today = startIdx;
      trailingIdx = startIdx - nbInitialElementNeeded;
      highestIdx = -1;
      highest = 0.0;
      lowestIdx = -1;
      lowest = 0.0;
      while( today <= endIdx ) {
         tmpHigh = inHigh[today];
         tmpLow = inLow[today];
         if( highestIdx < trailingIdx ) {
            highestIdx = trailingIdx;
            highest = inHigh[highestIdx];
            i = highestIdx;
            while( ++i <= today ) {
               tmpHigh = inHigh[i];
               if( tmpHigh > highest ) {
                  highestIdx = i;
                  highest = tmpHigh;
               }
            }
         } else if( tmpHigh >= highest ) {
            highestIdx = today;
            highest = tmpHigh;
         }
         if( lowestIdx < trailingIdx ) {
            lowestIdx = trailingIdx;
            lowest = inLow[lowestIdx];
            i = lowestIdx;
            while( ++i <= today ) {
               tmpLow = inLow[i];
               if( tmpLow < lowest ) {
                  lowestIdx = i;
                  lowest = tmpLow;
               }
            }
         } else if( tmpLow <= lowest ) {
            lowestIdx = today;
            lowest = tmpLow;
         }
         outRealUpperBand[outIdx * outStride] = highest;
         outRealLowerBand[outIdx * outStride] = lowest;
         outRealMiddleBand[outIdx * outStride] = (highest + lowest) / 2.0;
         outIdx += 1;
         trailingIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int capX = today - trailingIdx + 1;
      if( capX < 1 || capX > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int physX = 1;
      while( physX < capX ) {
         physX <<= 1;
      }
      double[] capX_inHigh = new double[physX];
      double[] capX_inLow = new double[physX];
      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {
         capX_inHigh[fillJ & (physX - 1)] = inHigh[fillJ];
         capX_inLow[fillJ & (physX - 1)] = inLow[fillJ];
      }
      sp.lowest = lowest;
      sp.highest = highest;
      sp.trailingIdx = trailingIdx;
      sp.lowestIdx = lowestIdx;
      sp.highestIdx = highestIdx;
      sp.i = i;
      sp.today = today;
      sp.xMask = physX - 1;
      sp.x_inHigh = capX_inHigh;
      sp.x_inLow = capX_inLow;
      sp.cur_outRealUpperBand = outRealUpperBand[(outNBElement.value - 1) * outStride];
      sp.cur_outRealMiddleBand = outRealMiddleBand[(outNBElement.value - 1) * outStride];
      sp.cur_outRealLowerBand = outRealLowerBand[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* donchianOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   DonchianStream donchianOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      DonchianStream sp = new DonchianStream();
      RetCode retCode = donchianOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DONCHIAN openAndFill", inHigh.length, startIdx, donchianLookback(optInTimePeriod));
      }
      throw streamFailure("DONCHIAN openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind donchianOpen (composition seam). */
   DonchianStream donchianOpenInternal( double inHigh[], double inLow[], int startIdx, int optInTimePeriod )
   {
      DonchianStream sp = new DonchianStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outRealUpperBand = new double[1];
      double[] sink_outRealMiddleBand = new double[1];
      double[] sink_outRealLowerBand = new double[1];
      RetCode retCode = donchianOpenImpl(sp, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("DONCHIAN open", inHigh.length, startIdx, donchianLookback(optInTimePeriod));
      }
      throw streamFailure("DONCHIAN open", retCode);
   }
   /**
    * Open a live DONCHIAN stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#donchian} at that bar.
    * <p>The history must hold at least {@code donchianLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public DonchianStream donchianOpen( double inHigh[], double inLow[], int optInTimePeriod )
   {
      requireArgument("DONCHIAN open", "inHigh", inHigh);
      requireHistory("DONCHIAN open", inHigh.length);
      requireArgument("DONCHIAN open", "inLow", inLow);
      requireHistoryLength("DONCHIAN open", "inLow", inLow.length, inHigh.length);
      return donchianOpenInternal(inHigh, inLow, 0, optInTimePeriod);
   }
   /**
    * {@link Core#donchianOpen} that also fills the output array(s) bit-identically
    * to {@link Core#donchian} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link DonchianStream#outRange()}.
    */
   public DonchianStream donchianOpenAndFill( double inHigh[], double inLow[], int optInTimePeriod, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      requireArgument("DONCHIAN openAndFill", "inHigh", inHigh);
      requireHistory("DONCHIAN openAndFill", inHigh.length);
      requireArgument("DONCHIAN openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("DONCHIAN openAndFill", inHigh.length, donchianLookback(optInTimePeriod));
      requireHistoryLength("DONCHIAN openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("DONCHIAN openAndFill", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("DONCHIAN openAndFill", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("DONCHIAN openAndFill", "outRealLowerBand", outRealLowerBand, guardOutLen);
      if( outRealUpperBand == inHigh || outRealUpperBand == inLow || outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == inHigh || outRealMiddleBand == inLow || outRealMiddleBand == outRealLowerBand || outRealLowerBand == inHigh || outRealLowerBand == inLow ) {
         throw streamFailure("DONCHIAN openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return donchianOpenAndFillInternal(inHigh, inLow, 0, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
   }
