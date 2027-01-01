/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  010802 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  090626 MF,CC Fix #395. Divide by the range, scale after, then clamp: the
 *               hoisted `(highest-lowest)/-100.0` underflowed to 0.0 on a
 *               denormal range that the guard still called "not flat", and
 *               the pre-scaled divisor left the documented [-100,0] bound.
 *  122426 MF,CC #763. A flat window answers the neutral -50, not 0.
 */

   /**
    * Number of leading input bars {@link Core#willr} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Lookback bars for the high/low range (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int willrLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#willr}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Lookback bars for the high/low range (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int willrDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( willrLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode willrImpl( int startIdx,
                      int endIdx,
                      double inHigh[],
                      double inLow[],
                      double inClose[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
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
      double tmp;
      double tempReal;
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
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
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
      if( keyable(inHigh, startIdx - willrLookback(optInTimePeriod), endIdx) && keyable(inLow, startIdx - willrLookback(optInTimePeriod), endIdx) ) {
         return willrKeyedImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outReal);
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
         highest = inHigh[i];
         lowest = inLow[i];
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = inHigh[i];
            if( tmp > highest ) {
               highest = tmp;
            }
            tmp = inLow[i];
            if( tmp < lowest ) {
               lowest = tmp;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         /* Divide by the range itself and scale after: the guard has to test the
          * very expression the division uses, or a scaling step can carry a
          * guarded-non-zero into a zero divisor. It is also what puts a close on
          * the period low at exactly -100.
          *
          * The band is the range against ITS OWN two extremes, not a fixed
          * constant: the range carries the quote unit, so a constant answers
          * "flat" for every window of an instrument quoted below it (issue #253).
          * It absorbs the machine-flat window an exact test would divide into
          * [-100,0] noise (issue #107 / STOCH).
          *
          * The clamp is unreachable while lowest <= close <= highest -- the
          * quotient is <= 1 under any rounding mode. Its domain is the close
          * outside its own bar, which nothing here validates.
          */
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempReal = (highest - inClose[today]) / (highest - lowest) * -100.0;
            if( tempReal > 0.0 ) {
               tempReal = 0.0;
            } else if( tempReal < -100.0 ) {
               tempReal = -100.0;
            }
            outReal[outIdx++] = tempReal;
         } else {
            outReal[outIdx++] = -50.0;
         }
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
            highest = inHigh[blockNext];
            lowest = inLow[blockNext];
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = inHigh[blockNext + i];
               if( tmp > highest ) {
                  highest = tmp;
               }
               tmp = inLow[blockNext + i];
               if( tmp < lowest ) {
                  lowest = tmp;
               }
               preHighest[i] = highest;
               preLowest[i] = lowest;
               i += 1;
            }
            /* Combine and emit. The suffix half is the older one, so
             * preferring it on a tie keeps the earliest-wins rule. The
             * bar being emitted for offset m is today+m-1: 'today' was
             * advanced once above and is not touched inside this loop.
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
               if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
                  tempReal = (highest - inClose[today + m - 1]) / (highest - lowest) * -100.0;
                  if( tempReal > 0.0 ) {
                     tempReal = 0.0;
                  } else if( tempReal < -100.0 ) {
                     tempReal = -100.0;
                  }
                  outReal[outIdx++] = tempReal;
               } else {
                  outReal[outIdx++] = -50.0;
               }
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
   RetCode willrKeyedImpl( int startIdx,
                           int endIdx,
                           double inHigh[],
                           double inLow[],
                           double inClose[],
                           int optInTimePeriod,
                           MInteger outBegIdx,
                           MInteger outNBElement,
                           double outReal[] )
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
      long tmp;
      double tempReal;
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
         highest = Double.doubleToRawLongBits(inHigh[i]);
         lowest = Double.doubleToRawLongBits(inLow[i]);
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = Double.doubleToRawLongBits(inHigh[i]);
            highest = keyMax(highest, tmp);
            tmp = Double.doubleToRawLongBits(inLow[i]);
            lowest = keyMin(lowest, tmp);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
            tempReal = (Double.longBitsToDouble(highest) - inClose[today]) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * -100.0;
            if( tempReal > 0.0 ) {
               tempReal = 0.0;
            } else if( tempReal < -100.0 ) {
               tempReal = -100.0;
            }
            outReal[outIdx++] = tempReal;
         } else {
            outReal[outIdx++] = -50.0;
         }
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
            highest = Double.doubleToRawLongBits(inHigh[blockNext]);
            lowest = Double.doubleToRawLongBits(inLow[blockNext]);
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = Double.doubleToRawLongBits(inHigh[blockNext + i]);
               highest = keyMax(highest, tmp);
               tmp = Double.doubleToRawLongBits(inLow[blockNext + i]);
               lowest = keyMin(lowest, tmp);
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
               if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
                  tempReal = (Double.longBitsToDouble(highest) - inClose[today + m - 1]) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * -100.0;
                  if( tempReal > 0.0 ) {
                     tempReal = 0.0;
                  } else if( tempReal < -100.0 ) {
                     tempReal = -100.0;
                  }
                  outReal[outIdx++] = tempReal;
               } else {
                  outReal[outIdx++] = -50.0;
               }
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
   RetCode willrImpl( int startIdx,
                      int endIdx,
                      float inHigh[],
                      float inLow[],
                      float inClose[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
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
      double tmp;
      double tempReal;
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
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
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
      if( keyable(inHigh, startIdx - willrLookback(optInTimePeriod), endIdx) && keyable(inLow, startIdx - willrLookback(optInTimePeriod), endIdx) ) {
         return willrKeyedImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outReal);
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
         highest = (double)inHigh[i];
         lowest = (double)inLow[i];
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = (double)inHigh[i];
            if( tmp > highest ) {
               highest = tmp;
            }
            tmp = (double)inLow[i];
            if( tmp < lowest ) {
               lowest = tmp;
            }
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempReal = (highest - (double)inClose[today]) / (highest - lowest) * -100.0;
            if( tempReal > 0.0 ) {
               tempReal = 0.0;
            } else if( tempReal < -100.0 ) {
               tempReal = -100.0;
            }
            outReal[outIdx++] = tempReal;
         } else {
            outReal[outIdx++] = -50.0;
         }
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
            highest = (double)inHigh[blockNext];
            lowest = (double)inLow[blockNext];
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = (double)inHigh[blockNext + i];
               if( tmp > highest ) {
                  highest = tmp;
               }
               tmp = (double)inLow[blockNext + i];
               if( tmp < lowest ) {
                  lowest = tmp;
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
               if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
                  tempReal = (highest - (double)inClose[today + m - 1]) / (highest - lowest) * -100.0;
                  if( tempReal > 0.0 ) {
                     tempReal = 0.0;
                  } else if( tempReal < -100.0 ) {
                     tempReal = -100.0;
                  }
                  outReal[outIdx++] = tempReal;
               } else {
                  outReal[outIdx++] = -50.0;
               }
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
   RetCode willrKeyedImpl( int startIdx,
                           int endIdx,
                           float inHigh[],
                           float inLow[],
                           float inClose[],
                           int optInTimePeriod,
                           MInteger outBegIdx,
                           MInteger outNBElement,
                           double outReal[] )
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
      long tmp;
      double tempReal;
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
         highest = Double.doubleToRawLongBits((double)inHigh[i]);
         lowest = Double.doubleToRawLongBits((double)inLow[i]);
         sufHighest[optInTimePeriod - 1] = highest;
         sufLowest[optInTimePeriod - 1] = lowest;
         while( i > blockStart ) {
            i -= 1;
            tmp = Double.doubleToRawLongBits((double)inHigh[i]);
            highest = keyMax(highest, tmp);
            tmp = Double.doubleToRawLongBits((double)inLow[i]);
            lowest = keyMin(lowest, tmp);
            sufHighest[i - blockStart] = highest;
            sufLowest[i - blockStart] = lowest;
         }
         highest = sufHighest[0];
         lowest = sufLowest[0];
         if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
            tempReal = (Double.longBitsToDouble(highest) - (double)inClose[today]) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * -100.0;
            if( tempReal > 0.0 ) {
               tempReal = 0.0;
            } else if( tempReal < -100.0 ) {
               tempReal = -100.0;
            }
            outReal[outIdx++] = tempReal;
         } else {
            outReal[outIdx++] = -50.0;
         }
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
            highest = Double.doubleToRawLongBits((double)inHigh[blockNext]);
            lowest = Double.doubleToRawLongBits((double)inLow[blockNext]);
            preHighest[0] = highest;
            preLowest[0] = lowest;
            i = 1;
            while( i < nAvail ) {
               tmp = Double.doubleToRawLongBits((double)inHigh[blockNext + i]);
               highest = keyMax(highest, tmp);
               tmp = Double.doubleToRawLongBits((double)inLow[blockNext + i]);
               lowest = keyMin(lowest, tmp);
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
               if( !(Math.abs(Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) <= 0.00000000000001 * (Math.abs(Double.longBitsToDouble(highest)) + Math.abs(Double.longBitsToDouble(lowest)))) ) {
                  tempReal = (Double.longBitsToDouble(highest) - (double)inClose[today + m - 1]) / (Double.longBitsToDouble(highest) - Double.longBitsToDouble(lowest)) * -100.0;
                  if( tempReal > 0.0 ) {
                     tempReal = 0.0;
                  } else if( tempReal < -100.0 ) {
                     tempReal = -100.0;
                  }
                  outReal[outIdx++] = tempReal;
               } else {
                  outReal[outIdx++] = -50.0;
               }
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
    * Williams' %R momentum oscillator over a rolling period, bounded in [-100,
    * 0]. Measures where the current close sits relative to the high-low range
    * of the last N bars. Near 0 = close at period high (overbought); near -100
    * = close at period low (oversold).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/willr">ta-lib.org/functions/willr</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>When the high-low range over the window is zero, %R is 0/0 and takes the neutral -50. Up to 0.8.4 it was 0, which was wrongly read as overbought.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#willrLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Lookback bars for the high/low range (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Williams' %R value in [-100, 0]. Must hold at least
    *        {@code endIdx - max(startIdx, willrLookback(...)) + 1} values, and never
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
    * @see Core#stoch
    * @see Core#stochf
    * @see Core#minmax
    */
   public OutRange willr( int startIdx,
                          int endIdx,
                          double inHigh[],
                          double inLow[],
                          double inClose[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("WILLR", startIdx, endIdx);
      int guardStart = clampedStart("WILLR", startIdx, willrLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("WILLR", "inHigh", inHigh, guardInLen);
      requireLength("WILLR", "inLow", inLow, guardInLen);
      requireLength("WILLR", "inClose", inClose, guardInLen);
      requireLength("WILLR", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = willrImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("WILLR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Williams' %R momentum oscillator over a rolling period, bounded in [-100,
    * 0]. Measures where the current close sits relative to the high-low range
    * of the last N bars. Near 0 = close at period high (overbought); near -100
    * = close at period low (oversold).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/willr">ta-lib.org/functions/willr</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>When the high-low range over the window is zero, %R is 0/0 and takes the neutral -50. Up to 0.8.4 it was 0, which was wrongly read as overbought.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#willrLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Lookback bars for the high/low range (default 14;
    *        range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Williams' %R value in [-100, 0]. Must hold at least
    *        {@code endIdx - max(startIdx, willrLookback(...)) + 1} values, and never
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
    * @see Core#stoch
    * @see Core#stochf
    * @see Core#minmax
    */
   public OutRange willr( int startIdx,
                          int endIdx,
                          float inHigh[],
                          float inLow[],
                          float inClose[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("WILLR", startIdx, endIdx);
      int guardStart = clampedStart("WILLR", startIdx, willrLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("WILLR", "inHigh", inHigh, guardInLen);
      requireLength("WILLR", "inLow", inLow, guardInLen);
      requireLength("WILLR", "inClose", inClose, guardInLen);
      requireLength("WILLR", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = willrImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("WILLR", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using willr_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live WILLR stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#willr} over the same series.
    * Open with {@link Core#willrOpen}; there is no close — the handle is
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
   public static final class WillrStream {
      private double hhPre;
      private double hhRest;
      private double llPre;
      private double llRest;
      private int lastP;
      private int hhBuf_Idx;
      private int maxIdx_hhBuf;
      private double[] cb_hhBuf;
      private double[] cb_llBuf;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private WillrStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#willr} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value()} keeps answering the previous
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
            throw failure("WILLR advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private WillrStream( WillrStream other ) {
         this.hhPre = other.hhPre;
         this.hhRest = other.hhRest;
         this.llPre = other.llPre;
         this.llRest = other.llRest;
         this.lastP = other.lastP;
         this.hhBuf_Idx = other.hhBuf_Idx;
         this.maxIdx_hhBuf = other.maxIdx_hhBuf;
         this.cb_hhBuf = other.cb_hhBuf.clone();
         this.cb_llBuf = other.cb_llBuf.clone();
         this.cur_outReal = other.cur_outReal;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, returning the new current value.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value()} still answers the previous value. Re-feed the bar when a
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
      public double update( double inHigh, double inLow, double inClose ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("WILLR update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("WILLR update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         Core.willrStepImpl(this, inHigh, inLow, inClose);
         this.outRangeCount++;
         return this.cur_outReal;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inHigh, double inLow, double inClose ) {
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("WILLR peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         WillrStream sp = this;
         double lowest;
         double highest;
         double tempReal;
         double tempHT;
         double tempLT;
         double cur_outReal;
         tempHT = inHigh;
         tempLT = inLow;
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
         /* Same rule, band and clamp as the block scan above. */
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempReal = (highest - inClose) / (highest - lowest) * -100.0;
            if( tempReal > 0.0 ) {
               tempReal = 0.0;
            } else if( tempReal < -100.0 ) {
               tempReal = -100.0;
            }
            cur_outReal = tempReal;
         } else {
            cur_outReal = -50.0;
         }
         return cur_outReal;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} returned.
       * A pure field read; {@code peek} does not change it.
       */
      public double value() {
         return this.cur_outReal;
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
      public WillrStream clone() {
         return new WillrStream(this);
      }
   }
   private static void willrStepImpl( WillrStream sp, double inHigh, double inLow, double inClose )
   {
      double preHi;
      double preLo;
      double lowest;
      double highest;
      double tempReal;
      double sufHi;
      double sufLo;
      double tempHT;
      double tempLT;
      int ip;
      tempHT = inHigh;
      tempLT = inLow;
      highest = sp.hhRest;
      highest = Math.max(tempHT, highest) + 0.0;
      lowest = sp.llRest;
      lowest = Math.min(tempLT, lowest) + 0.0;
      /* Same rule, band and clamp as the block scan above. */
      if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
         tempReal = (highest - inClose) / (highest - lowest) * -100.0;
         if( tempReal > 0.0 ) {
            tempReal = 0.0;
         } else if( tempReal < -100.0 ) {
            tempReal = -100.0;
         }
         sp.cur_outReal = tempReal;
      } else {
         sp.cur_outReal = -50.0;
      }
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
   private RetCode willrOpenImpl( WillrStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double[] hhBuf;
      int hhBuf_Idx = 0;
      int maxIdx_hhBuf = 0;
      double[] llBuf;
      int llBuf_Idx = 0;
      int maxIdx_llBuf = 0;
      double preHi = 0;
      double preLo = 0;
      double lowest;
      double highest;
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
      lowest = 0.0;
      highest = lowest;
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
      sufHi = inHigh[today - 1];
      sufLo = inLow[today - 1];
      ip = lastP;
      while( ip > 0 ) {
         tempReal = inHigh[today + ip - 1 - lastP];
         sufHi = Math.max(tempReal, sufHi);
         hhBuf[ip] = sufHi;
         tempReal = inLow[today + ip - 1 - lastP];
         sufLo = Math.min(tempReal, sufLo);
         llBuf[ip] = sufLo;
         ip -= 1;
      }
      hhRest = sufHi;
      llRest = sufLo;
      while( today <= endIdx ) {
         tempHT = inHigh[today];
         tempLT = inLow[today];
         highest = hhRest;
         highest = Math.max(tempHT, highest) + 0.0;
         lowest = llRest;
         lowest = Math.min(tempLT, lowest) + 0.0;
         /* Same rule, band and clamp as the block scan above. */
         if( !(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest))) ) {
            tempReal = (highest - inClose[today]) / (highest - lowest) * -100.0;
            if( tempReal > 0.0 ) {
               tempReal = 0.0;
            } else if( tempReal < -100.0 ) {
               tempReal = -100.0;
            }
            outReal[outIdx++ * outStride] = tempReal;
         } else {
            outReal[outIdx++ * outStride] = -50.0;
         }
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
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* willrOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   WillrStream willrOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      WillrStream sp = new WillrStream();
      RetCode retCode = willrOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("WILLR openAndFill", inHigh.length, startIdx, willrLookback(optInTimePeriod));
      }
      throw streamFailure("WILLR openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind willrOpen (composition seam). */
   WillrStream willrOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod )
   {
      WillrStream sp = new WillrStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = willrOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("WILLR open", inHigh.length, startIdx, willrLookback(optInTimePeriod));
      }
      throw streamFailure("WILLR open", retCode);
   }
   /**
    * Open a live WILLR stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#willr} at that bar.
    * <p>The history must hold at least {@code willrLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public WillrStream willrOpen( double inHigh[], double inLow[], double inClose[], int optInTimePeriod )
   {
      requireArgument("WILLR open", "inHigh", inHigh);
      requireHistory("WILLR open", inHigh.length);
      requireArgument("WILLR open", "inLow", inLow);
      requireArgument("WILLR open", "inClose", inClose);
      requireHistoryLength("WILLR open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("WILLR open", "inClose", inClose.length, inHigh.length);
      return willrOpenInternal(inHigh, inLow, inClose, 0, optInTimePeriod);
   }
   /**
    * {@link Core#willrOpen} that also fills the output array(s) bit-identically
    * to {@link Core#willr} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link WillrStream#outRange()}.
    */
   public WillrStream willrOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("WILLR openAndFill", "inHigh", inHigh);
      requireHistory("WILLR openAndFill", inHigh.length);
      requireArgument("WILLR openAndFill", "inLow", inLow);
      requireArgument("WILLR openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("WILLR openAndFill", inHigh.length, willrLookback(optInTimePeriod));
      requireHistoryLength("WILLR openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("WILLR openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("WILLR openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow || outReal == inClose ) {
         throw streamFailure("WILLR openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return willrOpenAndFillInternal(inHigh, inLow, inClose, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
