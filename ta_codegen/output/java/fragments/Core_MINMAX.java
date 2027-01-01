/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AC       Angelo Ciceri
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120906 AC   Creation
 */

   /**
    * Number of leading input bars {@link Core#minmax} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Rolling window length (default 30; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int minmaxLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#minmax}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Rolling window length (default 30; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int minmaxDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( minmaxLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 2 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode minmaxImpl( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outMin[],
                       double outMax[] )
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
      double highest;
      double lowest;
      double tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int trailingIdx;
      int today;
      int i;
      int blockStart;
      int nAvail;
      int m;
      int blockNext;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outMin == outMax ) {
         return RetCode.BAD_PARAM ;
      }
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
       * Note that this algorithm allows the input and
       * output to be the same buffer.
       *
       * Van Herk / Gil-Werman block scan, block-batched form. The p outputs
       * belonging to one block boundary are produced together: one backward
       * pass builds the older block's suffix extrema, one forward pass builds
       * the newer block's prefix extrema, and a third pass combines them.
       * Both extrema travel in the same passes.
       * All the loops are straight-line with no data-dependent branching,
       * which is what lets a compiler vectorize them, and the work per bar is
       * a fixed number of comparisons regardless of period. Every scratch
       * array holds COPIES, so input and output may alias.
       *
       * Producing a whole block at a time is also why this cannot be turned
       * into a per-bar automaton, so the streaming tier runs
       * an alternate. See issue #147.
       */
      outIdx = 0;
      today = startIdx;
      trailingIdx = startIdx - nbInitialElementNeeded;
      if( keyable(inReal, startIdx - minmaxLookback(optInTimePeriod), endIdx) ) {
         return minmaxKeyedImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new double[optInTimePeriod];
      maxIdx_sufHighest = (optInTimePeriod)-1;
      sufHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new double[optInTimePeriod];
      maxIdx_preHighest = (optInTimePeriod)-1;
      preHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new double[optInTimePeriod];
      maxIdx_sufLowest = (optInTimePeriod)-1;
      sufLowest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new double[optInTimePeriod];
      maxIdx_preLowest = (optInTimePeriod)-1;
      preLowest_Idx = 0;
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         /* Suffix extrema of the block [blockStart, blockStart+p-1], which
          * is fully available here: today == blockStart+p-1 <= endIdx.
          * Scanning backward while keeping the incumbent on a tie
          * leaves the later element holding a tie, which is what lets this
          * compile to a single min/max instruction.
          */
         i = blockStart + optInTimePeriod - 1;
         highest = inReal[i];
         lowest = highest;
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = inReal[i];
            if( tmpHigh > highest ) {
               highest = tmpHigh;
            }
            if( tmpHigh < lowest ) {
               lowest = tmpHigh;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outMax[outIdx] = sufHighest[0];
         outMin[outIdx] = sufLowest[0];
         outIdx += 1;
         trailingIdx += 1;
         today += 1;
         if( today > endIdx ) {
            blockStart = blockStart + optInTimePeriod;
         } else {
            /* Prefix extrema of the next block, clamped to what remains.
             * Forward, keeping the incumbent on a tie: earliest wins again.
             */
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = inReal[blockNext];
            lowest = highest;
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = inReal[blockNext + i];
               if( tmpHigh > highest ) {
                  highest = tmpHigh;
               }
               if( tmpHigh < lowest ) {
                  lowest = tmpHigh;
               }
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            /* Combine. The suffix half is the older one, so preferring it
             * on a tie keeps the earliest-wins rule.
             */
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
               outMax[outIdx] = highest;
               outMin[outIdx] = lowest;
               outIdx += 1;
               m += 1;
            }
            trailingIdx = trailingIdx + nAvail;
            today = today + nAvail;
            blockStart = blockStart + optInTimePeriod;
         }
      }
      /* Keep the outBegIdx relative to the
       * caller input before returning.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /* Exact only where keyable() held for every scanned input over [startIdx - lookback, endIdx]. */
   RetCode minmaxKeyedImpl( int startIdx,
                            int endIdx,
                            double inReal[],
                            int optInTimePeriod,
                            MInteger outBegIdx,
                            MInteger outNBElement,
                            double outMin[],
                            double outMax[] )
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
      long highest;
      long lowest;
      long tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int trailingIdx;
      int today;
      int i;
      int blockStart;
      int nAvail;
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
      trailingIdx = startIdx - nbInitialElementNeeded;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new long[optInTimePeriod];
      maxIdx_sufHighest = (optInTimePeriod)-1;
      sufHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new long[optInTimePeriod];
      maxIdx_preHighest = (optInTimePeriod)-1;
      preHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new long[optInTimePeriod];
      maxIdx_sufLowest = (optInTimePeriod)-1;
      sufLowest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new long[optInTimePeriod];
      maxIdx_preLowest = (optInTimePeriod)-1;
      preLowest_Idx = 0;
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = Double.doubleToRawLongBits(inReal[i]);
         lowest = highest;
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = Double.doubleToRawLongBits(inReal[i]);
            highest = keyMax(highest, tmpHigh);
            lowest = keyMin(lowest, tmpHigh);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outMax[outIdx] = Double.longBitsToDouble(sufHighest[0]);
         outMin[outIdx] = Double.longBitsToDouble(sufLowest[0]);
         outIdx += 1;
         trailingIdx += 1;
         today += 1;
         if( today > endIdx ) {
            blockStart = blockStart + optInTimePeriod;
         } else {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = Double.doubleToRawLongBits(inReal[blockNext]);
            lowest = highest;
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = Double.doubleToRawLongBits(inReal[blockNext + i]);
               highest = keyMax(highest, tmpHigh);
               lowest = keyMin(lowest, tmpHigh);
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
               outMax[outIdx] = Double.longBitsToDouble(highest);
               outMin[outIdx] = Double.longBitsToDouble(lowest);
               outIdx += 1;
               m += 1;
            }
            trailingIdx = trailingIdx + nAvail;
            today = today + nAvail;
            blockStart = blockStart + optInTimePeriod;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode minmaxImpl( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outMin[],
                       double outMax[] )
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
      double highest;
      double lowest;
      double tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int trailingIdx;
      int today;
      int i;
      int blockStart;
      int nAvail;
      int m;
      int blockNext;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( outMin == outMax ) {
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
      trailingIdx = startIdx - nbInitialElementNeeded;
      if( keyable(inReal, startIdx - minmaxLookback(optInTimePeriod), endIdx) ) {
         return minmaxKeyedImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new double[optInTimePeriod];
      maxIdx_sufHighest = (optInTimePeriod)-1;
      sufHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new double[optInTimePeriod];
      maxIdx_preHighest = (optInTimePeriod)-1;
      preHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new double[optInTimePeriod];
      maxIdx_sufLowest = (optInTimePeriod)-1;
      sufLowest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new double[optInTimePeriod];
      maxIdx_preLowest = (optInTimePeriod)-1;
      preLowest_Idx = 0;
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = (double)inReal[i];
         lowest = highest;
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = (double)inReal[i];
            if( tmpHigh > highest ) {
               highest = tmpHigh;
            }
            if( tmpHigh < lowest ) {
               lowest = tmpHigh;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outMax[outIdx] = sufHighest[0];
         outMin[outIdx] = sufLowest[0];
         outIdx += 1;
         trailingIdx += 1;
         today += 1;
         if( today > endIdx ) {
            blockStart = blockStart + optInTimePeriod;
         } else {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = (double)inReal[blockNext];
            lowest = highest;
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = (double)inReal[blockNext + i];
               if( tmpHigh > highest ) {
                  highest = tmpHigh;
               }
               if( tmpHigh < lowest ) {
                  lowest = tmpHigh;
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
               outMax[outIdx] = highest;
               outMin[outIdx] = lowest;
               outIdx += 1;
               m += 1;
            }
            trailingIdx = trailingIdx + nAvail;
            today = today + nAvail;
            blockStart = blockStart + optInTimePeriod;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /* Exact only where keyable() held for every scanned input over [startIdx - lookback, endIdx]. */
   RetCode minmaxKeyedImpl( int startIdx,
                            int endIdx,
                            float inReal[],
                            int optInTimePeriod,
                            MInteger outBegIdx,
                            MInteger outNBElement,
                            double outMin[],
                            double outMax[] )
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
      long highest;
      long lowest;
      long tmpHigh;
      int outIdx;
      int nbInitialElementNeeded;
      int trailingIdx;
      int today;
      int i;
      int blockStart;
      int nAvail;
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
      trailingIdx = startIdx - nbInitialElementNeeded;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufHighest = new long[optInTimePeriod];
      maxIdx_sufHighest = (optInTimePeriod)-1;
      sufHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preHighest = new long[optInTimePeriod];
      maxIdx_preHighest = (optInTimePeriod)-1;
      preHighest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sufLowest = new long[optInTimePeriod];
      maxIdx_sufLowest = (optInTimePeriod)-1;
      sufLowest_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      preLowest = new long[optInTimePeriod];
      maxIdx_preLowest = (optInTimePeriod)-1;
      preLowest_Idx = 0;
      blockStart = trailingIdx;
      while( today <= endIdx ) {
         i = blockStart + optInTimePeriod - 1;
         highest = Double.doubleToRawLongBits((double)inReal[i]);
         lowest = highest;
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmpHigh = Double.doubleToRawLongBits((double)inReal[i]);
            highest = keyMax(highest, tmpHigh);
            lowest = keyMin(lowest, tmpHigh);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         outMax[outIdx] = Double.longBitsToDouble(sufHighest[0]);
         outMin[outIdx] = Double.longBitsToDouble(sufLowest[0]);
         outIdx += 1;
         trailingIdx += 1;
         today += 1;
         if( today > endIdx ) {
            blockStart = blockStart + optInTimePeriod;
         } else {
            blockNext = blockStart + optInTimePeriod;
            nAvail = endIdx - blockNext + 1;
            if( nAvail > optInTimePeriod - 1 ) {
               nAvail = optInTimePeriod - 1;
            }
            highest = Double.doubleToRawLongBits((double)inReal[blockNext]);
            lowest = highest;
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmpHigh = Double.doubleToRawLongBits((double)inReal[blockNext + i]);
               highest = keyMax(highest, tmpHigh);
               lowest = keyMin(lowest, tmpHigh);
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
               outMax[outIdx] = Double.longBitsToDouble(highest);
               outMin[outIdx] = Double.longBitsToDouble(lowest);
               outIdx += 1;
               m += 1;
            }
            trailingIdx = trailingIdx + nAvail;
            today = today + nAvail;
            blockStart = blockStart + optInTimePeriod;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Returns both the lowest and highest values of the input over a rolling
    * window of the last optInTimePeriod bars. An overlap-study companion to MIN
    * and MAX that computes both extrema in one pass.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/minmax">ta-lib.org/functions/minmax</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#minmaxLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Values scanned for the window min and max.
    * @param optInTimePeriod Rolling window length (default 30; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outMin Lowest value in each rolling window. Must hold at least
    *        {@code endIdx - max(startIdx, minmaxLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMax Highest value in each rolling window. Must hold at least
    *        {@code endIdx - max(startIdx, minmaxLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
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
    * @see Core#min
    * @see Core#max
    * @see Core#minmaxindex
    * @see Core#minindex
    * @see Core#maxindex
    */
   public OutRange minmax( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double outMin[],
                           double outMax[] )
   {
      requireIndexRange("MINMAX", startIdx, endIdx);
      int guardStart = clampedStart("MINMAX", startIdx, minmaxLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MINMAX", "inReal", inReal, guardInLen);
      requireLength("MINMAX", "outMin", outMin, guardOutLen);
      requireLength("MINMAX", "outMax", outMax, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = minmaxImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MINMAX", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Returns both the lowest and highest values of the input over a rolling
    * window of the last optInTimePeriod bars. An overlap-study companion to MIN
    * and MAX that computes both extrema in one pass.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/minmax">ta-lib.org/functions/minmax</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#minmaxLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Values scanned for the window min and max.
    * @param optInTimePeriod Rolling window length (default 30; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outMin Lowest value in each rolling window. Must hold at least
    *        {@code endIdx - max(startIdx, minmaxLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outMax Highest value in each rolling window. Must hold at least
    *        {@code endIdx - max(startIdx, minmaxLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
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
    * @see Core#min
    * @see Core#max
    * @see Core#minmaxindex
    * @see Core#minindex
    * @see Core#maxindex
    */
   public OutRange minmax( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double outMin[],
                           double outMax[] )
   {
      requireIndexRange("MINMAX", startIdx, endIdx);
      int guardStart = clampedStart("MINMAX", startIdx, minmaxLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MINMAX", "inReal", inReal, guardInLen);
      requireLength("MINMAX", "outMin", outMin, guardOutLen);
      requireLength("MINMAX", "outMax", outMax, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = minmaxImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MINMAX", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using minmax_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live MINMAX stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#minmax} over the same series.
    * Open with {@link Core#minmaxOpen}; there is no close — the handle is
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
   public static final class MinmaxStream {
      private double hhPre;
      private double hhRest;
      private double llPre;
      private double llRest;
      private int lastP;
      private int hhBuf_Idx;
      private int maxIdx_hhBuf;
      private double[] cb_hhBuf;
      private double[] cb_llBuf;
      private double cur_outMin;
      private double cur_outMax;
      private int outRangeBegIdx;
      private int outRangeCount;

      private MinmaxStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#minmax} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(MinmaxOut)} keeps answering the previous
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
            throw failure("MINMAX advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private MinmaxStream( MinmaxStream other ) {
         this.hhPre = other.hhPre;
         this.hhRest = other.hhRest;
         this.llPre = other.llPre;
         this.llRest = other.llRest;
         this.lastP = other.lastP;
         this.hhBuf_Idx = other.hhBuf_Idx;
         this.maxIdx_hhBuf = other.maxIdx_hhBuf;
         this.cb_hhBuf = other.cb_hhBuf.clone();
         this.cb_llBuf = other.cb_llBuf.clone();
         this.cur_outMin = other.cur_outMin;
         this.cur_outMax = other.cur_outMax;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(MinmaxOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, MinmaxOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("MINMAX update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("MINMAX update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MINMAX update", "inReal");
         Core.minmaxStepImpl(this, inReal);
         this.outRangeCount++;
         out.min = this.cur_outMin;
         out.max = this.cur_outMax;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inReal, MinmaxOut out ) {
         requireArgument("MINMAX peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MINMAX peek", "inReal");
         MinmaxStream sp = this;
         double highest;
         double lowest;
         double tempHT;
         double tempLT;
         double cur_outMax;
         double cur_outMin;
         tempHT = inReal;
         tempLT = inReal;
         highest = sp.hhRest;
         if( tempHT > highest ) {
            highest = tempHT;
         }
         highest = highest + 0.0;
         lowest = sp.llRest;
         if( tempLT < lowest ) {
            lowest = tempLT;
         }
         lowest = lowest + 0.0;
         cur_outMax = highest;
         cur_outMin = lowest;
         out.min = cur_outMin;
         out.max = cur_outMax;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} wrote.
       * A pure field read; {@code peek} does not change it. Overwrites {@code out}.
       */
      public void value( MinmaxOut out ) {
         requireArgument("MINMAX value", "out", out);
         out.min = this.cur_outMin;
         out.max = this.cur_outMax;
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
      public MinmaxStream clone() {
         return new MinmaxStream(this);
      }
   }

   /**
    * The outputs of one MINMAX bar, written by the stream into an object the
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
   public static final class MinmaxOut {
      /** Lowest value in each rolling window. */
      public double min;
      /** Highest value in each rolling window. */
      public double max;
   }
   private static void minmaxStepImpl( MinmaxStream sp, double inReal )
   {
      double preHi;
      double preLo;
      double highest;
      double lowest;
      double tempReal;
      double sufHi;
      double sufLo;
      double tempHT;
      double tempLT;
      int ip;
      tempHT = inReal;
      tempLT = inReal;
      highest = sp.hhRest;
      highest = Math.max(tempHT, highest) + 0.0;
      lowest = sp.llRest;
      lowest = Math.min(tempLT, lowest) + 0.0;
      sp.cur_outMax = highest;
      sp.cur_outMin = lowest;
      preHi = sp.hhPre;
      preHi = Math.max(tempHT, preHi);
      preLo = sp.llPre;
      preLo = Math.min(tempLT, preLo);
      sp.hhPre = preHi;
      sp.llPre = preLo;
      sp.cb_hhBuf[sp.hhBuf_Idx] = tempHT;
      sp.cb_llBuf[sp.hhBuf_Idx] = tempLT;
      sp.hhBuf_Idx = sp.hhBuf_Idx + 1;
      if( sp.hhBuf_Idx > sp.maxIdx_hhBuf ) {
         sp.hhBuf_Idx = 0;
      }
      ip = (sp.hhBuf_Idx < sp.lastP) ? sp.hhBuf_Idx + 1 : 0;
      sufHi = sp.cb_hhBuf[ip];
      sufHi = Math.max(preHi, sufHi);
      sufLo = sp.cb_llBuf[ip];
      sufLo = Math.min(preLo, sufLo);
      if( sp.hhBuf_Idx == 0 ) {
         sufHi = sp.cb_hhBuf[sp.lastP];
         sufLo = sp.cb_llBuf[sp.lastP];
         ip = sp.lastP;
         while( ip > 1 ) {
            ip -= 1;
            tempReal = sp.cb_hhBuf[ip];
            sufHi = Math.max(tempReal, sufHi);
            sp.cb_hhBuf[ip] = sufHi;
            tempReal = sp.cb_llBuf[ip];
            sufLo = Math.min(tempReal, sufLo);
            sp.cb_llBuf[ip] = sufLo;
         }
         sp.hhPre = -1.7976931348623157e308;
         sp.llPre = 1.7976931348623157e308;
      }
      sp.hhRest = sufHi;
      sp.llRest = sufLo;
   }
   private RetCode minmaxOpenImpl( MinmaxStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outMin[], double outMax[], int outStride )
   {
      double[] hhBuf;
      int hhBuf_Idx = 0;
      int maxIdx_hhBuf = 0;
      double[] llBuf;
      int llBuf_Idx = 0;
      int maxIdx_llBuf = 0;
      double preHi = 0;
      double preLo = 0;
      double highest = 0;
      double lowest = 0;
      double tempReal = 0;
      double hhPre;
      double hhRest;
      double sufHi;
      double llPre;
      double llRest;
      double sufLo;
      double tempHT = 0;
      double tempLT = 0;
      int outIdx;
      int nbInitialElementNeeded;
      int today;
      int ip;
      int lastP;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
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
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      today = startIdx;
      /* Two pieces per window, both in the ring: the slots still to be replaced
       * hold the extreme of everything from that bar to the end of its block, and
       * the running extreme covers the bars of the block in progress. Each bar
       * leaves the extreme of the next window less its newest bar, which is all
       * the next output needs. The ring starts on a block boundary, holding the
       * bars before the first.
       */
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      hhBuf = new double[optInTimePeriod];
      maxIdx_hhBuf = (optInTimePeriod)-1;
      hhBuf_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      llBuf = new double[optInTimePeriod];
      maxIdx_llBuf = (optInTimePeriod)-1;
      llBuf_Idx = 0;
      lastP = optInTimePeriod - 1;
      hhPre = -1.7976931348623157e308;
      llPre = 1.7976931348623157e308;
      sufHi = inReal[today - 1];
      sufLo = inReal[today - 1];
      ip = lastP;
      while( ip > 0 ) {
         tempReal = inReal[today + ip - 1 - lastP];
         sufHi = Math.max(tempReal, sufHi);
         hhBuf[ip] = sufHi;
         tempReal = inReal[today + ip - 1 - lastP];
         sufLo = Math.min(tempReal, sufLo);
         llBuf[ip] = sufLo;
         ip -= 1;
      }
      hhRest = sufHi;
      llRest = sufLo;
      while( today <= endIdx ) {
         tempHT = inReal[today];
         tempLT = inReal[today];
         highest = hhRest;
         highest = Math.max(tempHT, highest) + 0.0;
         lowest = llRest;
         lowest = Math.min(tempLT, lowest) + 0.0;
         outMax[outIdx * outStride] = highest;
         outMin[outIdx * outStride] = lowest;
         outIdx += 1;
         preHi = hhPre;
         preHi = Math.max(tempHT, preHi);
         preLo = llPre;
         preLo = Math.min(tempLT, preLo);
         hhPre = preHi;
         llPre = preLo;
         hhBuf[hhBuf_Idx] = tempHT;
         llBuf[hhBuf_Idx] = tempLT;
         hhBuf_Idx++;
         if( hhBuf_Idx > maxIdx_hhBuf ) { hhBuf_Idx = 0; }
         ip = (hhBuf_Idx < lastP) ? hhBuf_Idx + 1 : 0;
         sufHi = hhBuf[ip];
         sufHi = Math.max(preHi, sufHi);
         sufLo = llBuf[ip];
         sufLo = Math.min(preLo, sufLo);
         if( hhBuf_Idx == 0 ) {
            sufHi = hhBuf[lastP];
            sufLo = llBuf[lastP];
            ip = lastP;
            while( ip > 1 ) {
               ip -= 1;
               tempReal = hhBuf[ip];
               sufHi = Math.max(tempReal, sufHi);
               hhBuf[ip] = sufHi;
               tempReal = llBuf[ip];
               sufLo = Math.min(tempReal, sufLo);
               llBuf[ip] = sufLo;
            }
            hhPre = -1.7976931348623157e308;
            llPre = 1.7976931348623157e308;
         }
         hhRest = sufHi;
         llRest = sufLo;
         today += 1;
      }
      /* Keep the outBegIdx relative to the
       * caller input before returning.
       */
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int capCb_hhBuf = maxIdx_hhBuf + 1;
      if( capCb_hhBuf > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_llBuf = maxIdx_llBuf + 1;
      if( capCb_llBuf > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.hhPre = hhPre;
      sp.hhRest = hhRest;
      sp.llPre = llPre;
      sp.llRest = llRest;
      sp.lastP = lastP;
      sp.hhBuf_Idx = hhBuf_Idx;
      sp.maxIdx_hhBuf = maxIdx_hhBuf;
      sp.cb_hhBuf = hhBuf;
      sp.cb_llBuf = llBuf;
      sp.cur_outMin = outMin[(outNBElement.value - 1) * outStride];
      sp.cur_outMax = outMax[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* minmaxOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MinmaxStream minmaxOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outMin[], double outMax[] )
   {
      MinmaxStream sp = new MinmaxStream();
      RetCode retCode = minmaxOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MINMAX openAndFill", inReal.length, startIdx, minmaxLookback(optInTimePeriod));
      }
      throw streamFailure("MINMAX openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind minmaxOpen (composition seam). */
   MinmaxStream minmaxOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      MinmaxStream sp = new MinmaxStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outMin = new double[1];
      double[] sink_outMax = new double[1];
      RetCode retCode = minmaxOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outMin, sink_outMax, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MINMAX open", inReal.length, startIdx, minmaxLookback(optInTimePeriod));
      }
      throw streamFailure("MINMAX open", retCode);
   }
   /**
    * Open a live MINMAX stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#minmax} at that bar.
    * <p>The history must hold at least {@code minmaxLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MinmaxStream minmaxOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("MINMAX open", "inReal", inReal);
      requireHistory("MINMAX open", inReal.length);
      return minmaxOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#minmaxOpen} that also fills the output array(s) bit-identically
    * to {@link Core#minmax} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MinmaxStream#outRange()}.
    */
   public MinmaxStream minmaxOpenAndFill( double inReal[], int optInTimePeriod, double outMin[], double outMax[] )
   {
      requireArgument("MINMAX openAndFill", "inReal", inReal);
      requireHistory("MINMAX openAndFill", inReal.length);
      int guardOutLen = openFillCount("MINMAX openAndFill", inReal.length, minmaxLookback(optInTimePeriod));
      requireLength("MINMAX openAndFill", "outMin", outMin, guardOutLen);
      requireLength("MINMAX openAndFill", "outMax", outMax, guardOutLen);
      if( outMin == inReal || outMin == outMax || outMax == inReal ) {
         throw streamFailure("MINMAX openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return minmaxOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
   }
