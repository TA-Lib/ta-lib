/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  RM       Robert Meier
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120307 RM     Initial Version
 *  120907 MF     Handling of a few limit cases
 *  071226 MF,CC  Fused single-loop rewrite: maintain the three band running
 *                sums (close for the middle band; the pointwise High/Low map for
 *                the upper/lower bands) over one shared trailing window, instead
 *                of two scratch buffers + three sma() calls. Enables streaming
 *                and is bit-identical to the prior three-SMA form (verified vs
 *                v0.6.4).
 *  082326 MF,CC  Fix #253. Scale the High+Low cancellation test to its own
 *                operands instead of the fixed TA_IS_ZERO band, which widened
 *                the bands of any instrument quoted small enough to fall
 *                under it.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  122026 MF,CC  TA_SMA's periodic re-sum, in batch and stream (#690).
 *  122426 MF,CC  Fix #762. A window of one price has all three bands on it.
 */

   /**
    * Number of leading input bars {@link Core#accbands} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod SMA smoothing period for all three bands (default
    *        20; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int accbandsLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return smaLookback(optInTimePeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#accbands}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod SMA smoothing period for all three bands (default
    *        20; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int accbandsDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( accbandsLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode accbandsImpl( int startIdx,
                         int endIdx,
                         double inHigh[],
                         double inLow[],
                         double inClose[],
                         int optInTimePeriod,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outRealUpperBand[],
                         double outRealMiddleBand[],
                         double outRealLowerBand[] )
   {
      double periodTotalUpper;
      double periodTotalMiddle;
      double periodTotalLower;
      double tempUpper;
      double tempLower;
      double trailingUpper;
      double trailingMiddle;
      double trailingLower;
      double tempReal;
      double flatTotal;
      double u0;
      double u1;
      double u2;
      double u3;
      double m0;
      double m1;
      double m2;
      double m3;
      double l0;
      double l1;
      double l2;
      double l3;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int runEndIdx;
      int blockEndIdx;
      int resumInterval;
      int nbFlat;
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
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = smaLookback(optInTimePeriod);
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Each band is a simple moving average maintained as a running sum over a
       * shared trailing window (all three share optInTimePeriod, so one trailing
       * index walks all three windows in lockstep):
       *    middle = SMA( close )
       *    upper  = SMA( high * (1 + 4*(high-low)/(high+low)) )
       *    lower  = SMA( low  * (1 - 4*(high-low)/(high+low)) )
       * When high+low is zero the upper/lower map degenerates to high/low.
       * Each accumulator keeps sma.c's running-sum order and its periodic
       * re-sum, so a band is TA_SMA over its mapped series bit for bit. The
       * High/Low map is a pure function recomputed from the raw bar. The leaving
       * values start at 0.0, so the first step is the exact add that ends sma.c's
       * seed.
       */
      periodTotalUpper = 0.0;
      periodTotalMiddle = 0.0;
      periodTotalLower = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      /* Warm up the running sums with the initial period,
       * except for the last value.
       */
      i = trailingIdx;
      while( i < startIdx ) {
         /* The band factor 4*(H-L)/(H+L) is a ratio of two prices, so it is
          * scale-free -- but H+L is a sum that CANCELS when the two prices have
          * opposite signs, and the factor then blows up on what is left of the
          * operands' last bits. Test the sum against ITS OWN operands, not against
          * a fixed band: an absolute threshold answers "cancelled" for every bar
          * of an instrument quoted small enough to fall under it, and widened
          * every band it touched (issue #253). Same test on all three sites, so
          * the bar that enters a running sum is the one that later leaves it.
          */
         tempReal = inHigh[i] + inLow[i];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i]))) ) {
            tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
            periodTotalUpper += inHigh[i] * (1 + tempReal);
            periodTotalLower += inLow[i] * (1 - tempReal);
         } else {
            periodTotalUpper += inHigh[i];
            periodTotalLower += inLow[i];
         }
         periodTotalMiddle += inClose[i];
         i = i + 1;
      }
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows the input and output to be the
       * same buffer: every trailing bar is read before any output is written.
       */
      trailingUpper = 0.0;
      trailingMiddle = 0.0;
      trailingLower = 0.0;
      outIdx = 0;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         while( i <= runEndIdx ) {
            /* A window the test below corrects has next to no range on any of its
             * bars: one bar per window finds it, and a moving price skips the test.
             * By short blocks, so the bars are still in the cache when the loop
             * reads them.
             */
            blockEndIdx = i + 511;
            if( blockEndIdx > runEndIdx ) {
               blockEndIdx = runEndIdx;
            }
            nbFlat = 0;
            for( j = i - lookbackTotal; j <= blockEndIdx; j += optInTimePeriod ) {
               if( inHigh[j] - inLow[j] <= 0.000001 * Math.abs(inHigh[j]) ) {
                  nbFlat += 1;
               }
            }
            while( i <= blockEndIdx ) {
               tempReal = inHigh[i] + inLow[i];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i]))) ) {
                  tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
                  tempUpper = inHigh[i] * (1 + tempReal);
                  tempLower = inLow[i] * (1 - tempReal);
               } else {
                  tempUpper = inHigh[i];
                  tempLower = inLow[i];
               }
               periodTotalUpper += tempUpper - trailingUpper;
               periodTotalMiddle += inClose[i] - trailingMiddle;
               periodTotalLower += tempLower - trailingLower;
               i = i + 1;
               /* The bar that leaves the window on the next step. */
               tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[trailingIdx]) + Math.abs(inLow[trailingIdx]))) ) {
                  tempReal = 4 * (inHigh[trailingIdx] - inLow[trailingIdx]) / tempReal;
                  trailingUpper = inHigh[trailingIdx] * (1 + tempReal);
                  trailingLower = inLow[trailingIdx] * (1 - tempReal);
               } else {
                  trailingUpper = inHigh[trailingIdx];
                  trailingLower = inLow[trailingIdx];
               }
               trailingMiddle = inClose[trailingIdx];
               trailingIdx = trailingIdx + 1;
               outRealUpperBand[outIdx] = periodTotalUpper / (double)optInTimePeriod;
               outRealMiddleBand[outIdx] = periodTotalMiddle / (double)optInTimePeriod;
               outRealLowerBand[outIdx] = periodTotalLower / (double)optInTimePeriod;
               /* A window of one price has all three bands on it (#762): the means of the
                * running sums are a rounding away, which would leave the price outside.
                */
               if( nbFlat > 0 ) {
                  if( tempUpper <= tempLower ) {
                     flatTotal = tempUpper * (double)optInTimePeriod;
                     if( Math.abs(periodTotalUpper - flatTotal) + Math.abs(periodTotalMiddle - flatTotal) + Math.abs(periodTotalLower - flatTotal) <= 0.000000000004 * Math.abs(flatTotal) ) {
                        outRealUpperBand[outIdx] = tempUpper;
                        outRealMiddleBand[outIdx] = tempUpper;
                        outRealLowerBand[outIdx] = tempUpper;
                     }
                  }
               }
               outIdx = outIdx + 1;
            }
         }
         /* sma.c's re-sum of the window each total covers, in the stream's
          * order. The oldest bar comes from the trailing values: at an output
          * aliasing an input its slot is overwritten.
          */
         if( i <= endIdx ) {
            u0 = 0.0;
            u1 = 0.0;
            u2 = 0.0;
            u3 = trailingUpper;
            m0 = 0.0;
            m1 = 0.0;
            m2 = 0.0;
            m3 = trailingMiddle;
            l0 = 0.0;
            l1 = 0.0;
            l2 = 0.0;
            l3 = trailingLower;
            for( j = i - lookbackTotal; j < i; j += 1 ) {
               tempReal = inHigh[j] + inLow[j];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[j]) + Math.abs(inLow[j]))) ) {
                  tempReal = 4 * (inHigh[j] - inLow[j]) / tempReal;
                  tempUpper = inHigh[j] * (1 + tempReal);
                  tempLower = inLow[j] * (1 - tempReal);
               } else {
                  tempUpper = inHigh[j];
                  tempLower = inLow[j];
               }
               tempReal = u0 + tempUpper;
               u0 = u1;
               u1 = u2;
               u2 = u3;
               u3 = tempReal;
               tempReal = m0 + inClose[j];
               m0 = m1;
               m1 = m2;
               m2 = m3;
               m3 = tempReal;
               tempReal = l0 + tempLower;
               l0 = l1;
               l1 = l2;
               l2 = l3;
               l3 = tempReal;
            }
            periodTotalUpper = u0 + u1 + (u2 + u3);
            periodTotalMiddle = m0 + m1 + (m2 + m3);
            periodTotalLower = l0 + l1 + (l2 + l3);
            runEndIdx = i + resumInterval - 1;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode accbandsImpl( int startIdx,
                         int endIdx,
                         float inHigh[],
                         float inLow[],
                         float inClose[],
                         int optInTimePeriod,
                         MInteger outBegIdx,
                         MInteger outNBElement,
                         double outRealUpperBand[],
                         double outRealMiddleBand[],
                         double outRealLowerBand[] )
   {
      double periodTotalUpper;
      double periodTotalMiddle;
      double periodTotalLower;
      double tempUpper;
      double tempLower;
      double trailingUpper;
      double trailingMiddle;
      double trailingLower;
      double tempReal;
      double flatTotal;
      double u0;
      double u1;
      double u2;
      double u3;
      double m0;
      double m1;
      double m2;
      double m3;
      double l0;
      double l1;
      double l2;
      double l3;
      int i;
      int j;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int runEndIdx;
      int blockEndIdx;
      int resumInterval;
      int nbFlat;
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
      lookbackTotal = smaLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      periodTotalUpper = 0.0;
      periodTotalMiddle = 0.0;
      periodTotalLower = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      i = trailingIdx;
      while( i < startIdx ) {
         tempReal = (double)inHigh[i] + (double)inLow[i];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs((double)inHigh[i]) + Math.abs((double)inLow[i]))) ) {
            tempReal = 4 * ((double)inHigh[i] - (double)inLow[i]) / tempReal;
            periodTotalUpper += (double)inHigh[i] * (1 + tempReal);
            periodTotalLower += (double)inLow[i] * (1 - tempReal);
         } else {
            periodTotalUpper += (double)inHigh[i];
            periodTotalLower += (double)inLow[i];
         }
         periodTotalMiddle += (double)inClose[i];
         i = i + 1;
      }
      trailingUpper = 0.0;
      trailingMiddle = 0.0;
      trailingLower = 0.0;
      outIdx = 0;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      runEndIdx = startIdx + resumInterval - 1;
      while( i <= endIdx ) {
         if( runEndIdx > endIdx ) {
            runEndIdx = endIdx;
         }
         while( i <= runEndIdx ) {
            blockEndIdx = i + 511;
            if( blockEndIdx > runEndIdx ) {
               blockEndIdx = runEndIdx;
            }
            nbFlat = 0;
            for( j = i - lookbackTotal; j <= blockEndIdx; j += optInTimePeriod ) {
               if( (double)inHigh[j] - (double)inLow[j] <= 0.000001 * Math.abs((double)inHigh[j]) ) {
                  nbFlat += 1;
               }
            }
            while( i <= blockEndIdx ) {
               tempReal = (double)inHigh[i] + (double)inLow[i];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs((double)inHigh[i]) + Math.abs((double)inLow[i]))) ) {
                  tempReal = 4 * ((double)inHigh[i] - (double)inLow[i]) / tempReal;
                  tempUpper = (double)inHigh[i] * (1 + tempReal);
                  tempLower = (double)inLow[i] * (1 - tempReal);
               } else {
                  tempUpper = (double)inHigh[i];
                  tempLower = (double)inLow[i];
               }
               periodTotalUpper += tempUpper - trailingUpper;
               periodTotalMiddle += (double)inClose[i] - trailingMiddle;
               periodTotalLower += tempLower - trailingLower;
               i = i + 1;
               tempReal = (double)inHigh[trailingIdx] + (double)inLow[trailingIdx];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs((double)inHigh[trailingIdx]) + Math.abs((double)inLow[trailingIdx]))) ) {
                  tempReal = 4 * ((double)inHigh[trailingIdx] - (double)inLow[trailingIdx]) / tempReal;
                  trailingUpper = (double)inHigh[trailingIdx] * (1 + tempReal);
                  trailingLower = (double)inLow[trailingIdx] * (1 - tempReal);
               } else {
                  trailingUpper = (double)inHigh[trailingIdx];
                  trailingLower = (double)inLow[trailingIdx];
               }
               trailingMiddle = (double)inClose[trailingIdx];
               trailingIdx = trailingIdx + 1;
               outRealUpperBand[outIdx] = periodTotalUpper / (double)optInTimePeriod;
               outRealMiddleBand[outIdx] = periodTotalMiddle / (double)optInTimePeriod;
               outRealLowerBand[outIdx] = periodTotalLower / (double)optInTimePeriod;
               if( nbFlat > 0 ) {
                  if( tempUpper <= tempLower ) {
                     flatTotal = tempUpper * (double)optInTimePeriod;
                     if( Math.abs(periodTotalUpper - flatTotal) + Math.abs(periodTotalMiddle - flatTotal) + Math.abs(periodTotalLower - flatTotal) <= 0.000000000004 * Math.abs(flatTotal) ) {
                        outRealUpperBand[outIdx] = tempUpper;
                        outRealMiddleBand[outIdx] = tempUpper;
                        outRealLowerBand[outIdx] = tempUpper;
                     }
                  }
               }
               outIdx = outIdx + 1;
            }
         }
         if( i <= endIdx ) {
            u0 = 0.0;
            u1 = 0.0;
            u2 = 0.0;
            u3 = trailingUpper;
            m0 = 0.0;
            m1 = 0.0;
            m2 = 0.0;
            m3 = trailingMiddle;
            l0 = 0.0;
            l1 = 0.0;
            l2 = 0.0;
            l3 = trailingLower;
            for( j = i - lookbackTotal; j < i; j += 1 ) {
               tempReal = (double)inHigh[j] + (double)inLow[j];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs((double)inHigh[j]) + Math.abs((double)inLow[j]))) ) {
                  tempReal = 4 * ((double)inHigh[j] - (double)inLow[j]) / tempReal;
                  tempUpper = (double)inHigh[j] * (1 + tempReal);
                  tempLower = (double)inLow[j] * (1 - tempReal);
               } else {
                  tempUpper = (double)inHigh[j];
                  tempLower = (double)inLow[j];
               }
               tempReal = u0 + tempUpper;
               u0 = u1;
               u1 = u2;
               u2 = u3;
               u3 = tempReal;
               tempReal = m0 + (double)inClose[j];
               m0 = m1;
               m1 = m2;
               m2 = m3;
               m3 = tempReal;
               tempReal = l0 + tempLower;
               l0 = l1;
               l1 = l2;
               l2 = l3;
               l3 = tempReal;
            }
            periodTotalUpper = u0 + u1 + (u2 + u3);
            periodTotalMiddle = m0 + m1 + (m2 + m3);
            periodTotalLower = l0 + l1 + (l2 + l3);
            runEndIdx = i + resumInterval - 1;
         }
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Acceleration Bands: three overlap lines around price. The middle band is
    * an SMA of the close; the upper/lower bands are SMAs of the high/low scaled
    * by an intraday-range factor.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/accbands">ta-lib.org/functions/accbands</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive or zero.</b> A bar whose high and low cancel, with the low below zero and the high above, adds its raw high and low to the bands in place of the scaled terms, and one that nearly cancels sends the bands far out. No error is returned.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#accbandsLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod SMA smoothing period for all three bands (default
    *        20; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outRealUpperBand SMA of the range-scaled high band. Must hold at
    *        least {@code endIdx - max(startIdx, accbandsLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
    * @param outRealMiddleBand SMA of the close. Must hold at least
    *        {@code endIdx - max(startIdx, accbandsLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outRealLowerBand SMA of the range-scaled low band. Must hold at
    *        least {@code endIdx - max(startIdx, accbandsLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#sma
    * @see Core#bbands
    */
   public OutRange accbands( int startIdx,
                             int endIdx,
                             double inHigh[],
                             double inLow[],
                             double inClose[],
                             int optInTimePeriod,
                             double outRealUpperBand[],
                             double outRealMiddleBand[],
                             double outRealLowerBand[] )
   {
      requireIndexRange("ACCBANDS", startIdx, endIdx);
      int guardStart = clampedStart("ACCBANDS", startIdx, accbandsLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ACCBANDS", "inHigh", inHigh, guardInLen);
      requireLength("ACCBANDS", "inLow", inLow, guardInLen);
      requireLength("ACCBANDS", "inClose", inClose, guardInLen);
      requireLength("ACCBANDS", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("ACCBANDS", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("ACCBANDS", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = accbandsImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ACCBANDS", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Acceleration Bands: three overlap lines around price. The middle band is
    * an SMA of the close; the upper/lower bands are SMAs of the high/low scaled
    * by an intraday-range factor.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/accbands">ta-lib.org/functions/accbands</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive or zero.</b> A bar whose high and low cancel, with the low below zero and the high above, adds its raw high and low to the bands in place of the scaled terms, and one that nearly cancels sends the bands far out. No error is returned.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#accbandsLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod SMA smoothing period for all three bands (default
    *        20; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outRealUpperBand SMA of the range-scaled high band. Must hold at
    *        least {@code endIdx - max(startIdx, accbandsLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
    * @param outRealMiddleBand SMA of the close. Must hold at least
    *        {@code endIdx - max(startIdx, accbandsLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
    * @param outRealLowerBand SMA of the range-scaled low band. Must hold at
    *        least {@code endIdx - max(startIdx, accbandsLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#sma
    * @see Core#bbands
    */
   public OutRange accbands( int startIdx,
                             int endIdx,
                             float inHigh[],
                             float inLow[],
                             float inClose[],
                             int optInTimePeriod,
                             double outRealUpperBand[],
                             double outRealMiddleBand[],
                             double outRealLowerBand[] )
   {
      requireIndexRange("ACCBANDS", startIdx, endIdx);
      int guardStart = clampedStart("ACCBANDS", startIdx, accbandsLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ACCBANDS", "inHigh", inHigh, guardInLen);
      requireLength("ACCBANDS", "inLow", inLow, guardInLen);
      requireLength("ACCBANDS", "inClose", inClose, guardInLen);
      requireLength("ACCBANDS", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("ACCBANDS", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("ACCBANDS", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = accbandsImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ACCBANDS", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using accbands_ALT2 for TA_ALT={STREAM,JAVA} */

   /**
    * A live ACCBANDS stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#accbands} over the same series.
    * Open with {@link Core#accbandsOpen}; there is no close — the handle is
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
   public static final class AccbandsStream {
      private Core core;
      private int optInTimePeriod;
      private double periodTotalUpper;
      private double periodTotalMiddle;
      private double periodTotalLower;
      private int lookbackTotal;
      private int resumIntervalMask;
      private int advancedCount;
      private int ringPos_trailingIdx;
      private int ringCap_trailingIdx;
      private double[] ring_trailingIdx_inHigh;
      private double[] ring_trailingIdx_inLow;
      private double[] ring_trailingIdx_inClose;
      private double cur_outRealUpperBand;
      private double cur_outRealMiddleBand;
      private double cur_outRealLowerBand;
      private int outRangeBegIdx;
      private int outRangeCount;
      /* The first outRangeCount at which update leaves its fast path: the step
         to it lands on a re-sum, or it is the ceiling. */
      private int nextEvent;

      private AccbandsStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#accbands} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(AccbandsOut)} keeps answering the previous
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
            throw failure("ACCBANDS advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
         this.advancedCount++;
         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )
            this.nextEvent++;
      }

      private AccbandsStream( AccbandsStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.periodTotalUpper = other.periodTotalUpper;
         this.periodTotalMiddle = other.periodTotalMiddle;
         this.periodTotalLower = other.periodTotalLower;
         this.lookbackTotal = other.lookbackTotal;
         this.resumIntervalMask = other.resumIntervalMask;
         this.advancedCount = other.advancedCount;
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_inHigh = other.ring_trailingIdx_inHigh.clone();
         this.ring_trailingIdx_inLow = other.ring_trailingIdx_inLow.clone();
         this.ring_trailingIdx_inClose = other.ring_trailingIdx_inClose.clone();
         this.cur_outRealUpperBand = other.cur_outRealUpperBand;
         this.cur_outRealMiddleBand = other.cur_outRealMiddleBand;
         this.cur_outRealLowerBand = other.cur_outRealLowerBand;
         this.nextEvent = other.nextEvent;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(AccbandsOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, double inClose, AccbandsOut out ) {
         if( this.outRangeCount < this.nextEvent && Double.isFinite(inHigh) && Double.isFinite(inLow) && Double.isFinite(inClose) ) {
            requireArgument("ACCBANDS update", "out", out);
            core.accbandsStepImpl(this, inHigh, inLow, inClose);
            this.outRangeCount++;
         } else {
            updateEvent(inHigh, inLow, inClose, out);
         }
         out.realUpperBand = this.cur_outRealUpperBand;
         out.realMiddleBand = this.cur_outRealMiddleBand;
         out.realLowerBand = this.cur_outRealLowerBand;
      }

      private void runEvents() {
         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;
         if( ((this.outRangeCount - this.advancedCount) & this.resumIntervalMask) == 0 ) {
            this.periodTotalUpper = accbandsRefresh(this);
            this.periodTotalMiddle = accbandsRefresh2(this);
            this.periodTotalLower = accbandsRefresh3(this);
         }
         int next = this.outRangeCount + ((this.advancedCount - this.outRangeCount - 1) & this.resumIntervalMask);
         if( next < nextEvent )
            nextEvent = next;
         this.nextEvent = nextEvent;
      }

      private void updateEvent( double inHigh, double inLow, double inClose, AccbandsOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("ACCBANDS update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("ACCBANDS update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("ACCBANDS update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         core.accbandsStepImpl(this, inHigh, inLow, inClose);
         this.outRangeCount++;
         runEvents();
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would write — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public void peek( double inHigh, double inLow, double inClose, AccbandsOut out ) {
         requireArgument("ACCBANDS peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("ACCBANDS peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         AccbandsStream sp = this;
         double tempUpper;
         double tempLower;
         double trailingUpper;
         double trailingLower;
         double tempReal;
         double flatTotal;
         double sumUpper;
         double sumMiddle;
         double sumLower;
         double cur_outRealLowerBand;
         double cur_outRealMiddleBand;
         double cur_outRealUpperBand;
         double periodTotalLower = sp.periodTotalLower;
         double periodTotalMiddle = sp.periodTotalMiddle;
         double periodTotalUpper = sp.periodTotalUpper;
         tempReal = inHigh + inLow;
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh) + Math.abs(inLow))) ) {
            tempReal = 4 * (inHigh - inLow) / tempReal;
            tempUpper = inHigh * (1 + tempReal);
            tempLower = inLow * (1 - tempReal);
         } else {
            tempUpper = inHigh;
            tempLower = inLow;
         }
         tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]))) ) {
            tempReal = 4 * (sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] - sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]) / tempReal;
            trailingUpper = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] * (1 + tempReal);
            trailingLower = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx] * (1 - tempReal);
         } else {
            trailingUpper = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx];
            trailingLower = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
         }
         sumUpper = periodTotalUpper + (tempUpper - trailingUpper);
         sumMiddle = periodTotalMiddle + (inClose - sp.ring_trailingIdx_inClose[sp.ringPos_trailingIdx]);
         sumLower = periodTotalLower + (tempLower - trailingLower);
         cur_outRealUpperBand = sumUpper / (double)sp.optInTimePeriod;
         cur_outRealMiddleBand = sumMiddle / (double)sp.optInTimePeriod;
         cur_outRealLowerBand = sumLower / (double)sp.optInTimePeriod;
         if( tempUpper <= tempLower ) {
            flatTotal = tempUpper * (double)sp.optInTimePeriod;
            if( Math.abs(sumUpper - flatTotal) + Math.abs(sumMiddle - flatTotal) + Math.abs(sumLower - flatTotal) <= 0.000000000004 * Math.abs(flatTotal) ) {
               cur_outRealUpperBand = tempUpper;
               cur_outRealMiddleBand = tempUpper;
               cur_outRealLowerBand = tempUpper;
            }
         }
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
      public void value( AccbandsOut out ) {
         requireArgument("ACCBANDS value", "out", out);
         out.realUpperBand = this.cur_outRealUpperBand;
         out.realMiddleBand = this.cur_outRealMiddleBand;
         out.realLowerBand = this.cur_outRealLowerBand;
      }

      /**
       * An independent fork of this stream: both evolve separately from here
       * on. Buffers are copied and sub-streams cloned recursively; the
       * {@link Core} reference is shared, since a {@code Core} is immutable
       * for a stream's lifetime.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public AccbandsStream clone() {
         return new AccbandsStream(this);
      }
   }

   /**
    * The outputs of one ACCBANDS bar, written by the stream into an object the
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
   public static final class AccbandsOut {
      /** SMA of the range-scaled high band. */
      public double realUpperBand;
      /** SMA of the close. */
      public double realMiddleBand;
      /** SMA of the range-scaled low band. */
      public double realLowerBand;
   }
   private static double accbandsRefresh( AccbandsStream sp )
   {
      double tempUpper;
      double tempLower;
      double tempReal;
      double u0;
      double u1;
      double u2;
      double u3;
      double m0;
      double m1;
      double m2;
      double m3;
      double l0;
      double l1;
      double l2;
      double l3;
      int j;
      tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]))) ) {
         tempReal = 4 * (sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] - sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]) / tempReal;
         u3 = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] * (1 + tempReal);
         l3 = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx] * (1 - tempReal);
      } else {
         u3 = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx];
         l3 = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      }
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      m0 = 0.0;
      m1 = 0.0;
      m2 = 0.0;
      m3 = sp.ring_trailingIdx_inClose[sp.ringPos_trailingIdx];
      l0 = 0.0;
      l1 = 0.0;
      l2 = 0.0;
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         tempReal = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] + sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) + Math.abs(sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]))) ) {
            tempReal = 4 * (sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) / tempReal;
            tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 + tempReal);
            tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 - tempReal);
         } else {
            tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
            tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         }
         tempReal = u0 + tempUpper;
         u0 = u1;
         u1 = u2;
         u2 = u3;
         u3 = tempReal;
         tempReal = m0 + sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         m0 = m1;
         m1 = m2;
         m2 = m3;
         m3 = tempReal;
         tempReal = l0 + tempLower;
         l0 = l1;
         l1 = l2;
         l2 = l3;
         l3 = tempReal;
      }
      return u0 + u1 + (u2 + u3);
   }

   private static double accbandsRefresh2( AccbandsStream sp )
   {
      double tempUpper;
      double tempLower;
      double tempReal;
      double u0;
      double u1;
      double u2;
      double u3;
      double m0;
      double m1;
      double m2;
      double m3;
      double l0;
      double l1;
      double l2;
      double l3;
      int j;
      tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]))) ) {
         tempReal = 4 * (sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] - sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]) / tempReal;
         u3 = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] * (1 + tempReal);
         l3 = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx] * (1 - tempReal);
      } else {
         u3 = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx];
         l3 = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      }
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      m0 = 0.0;
      m1 = 0.0;
      m2 = 0.0;
      m3 = sp.ring_trailingIdx_inClose[sp.ringPos_trailingIdx];
      l0 = 0.0;
      l1 = 0.0;
      l2 = 0.0;
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         tempReal = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] + sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) + Math.abs(sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]))) ) {
            tempReal = 4 * (sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) / tempReal;
            tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 + tempReal);
            tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 - tempReal);
         } else {
            tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
            tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         }
         tempReal = u0 + tempUpper;
         u0 = u1;
         u1 = u2;
         u2 = u3;
         u3 = tempReal;
         tempReal = m0 + sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         m0 = m1;
         m1 = m2;
         m2 = m3;
         m3 = tempReal;
         tempReal = l0 + tempLower;
         l0 = l1;
         l1 = l2;
         l2 = l3;
         l3 = tempReal;
      }
      return m0 + m1 + (m2 + m3);
   }

   private static double accbandsRefresh3( AccbandsStream sp )
   {
      double tempUpper;
      double tempLower;
      double tempReal;
      double u0;
      double u1;
      double u2;
      double u3;
      double m0;
      double m1;
      double m2;
      double m3;
      double l0;
      double l1;
      double l2;
      double l3;
      int j;
      tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]))) ) {
         tempReal = 4 * (sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] - sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]) / tempReal;
         u3 = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] * (1 + tempReal);
         l3 = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx] * (1 - tempReal);
      } else {
         u3 = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx];
         l3 = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      }
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      m0 = 0.0;
      m1 = 0.0;
      m2 = 0.0;
      m3 = sp.ring_trailingIdx_inClose[sp.ringPos_trailingIdx];
      l0 = 0.0;
      l1 = 0.0;
      l2 = 0.0;
      for( j = sp.lookbackTotal; j >= 1; j -= 1 ) {
         tempReal = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] + sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) + Math.abs(sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]))) ) {
            tempReal = 4 * (sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) / tempReal;
            tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 + tempReal);
            tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 - tempReal);
         } else {
            tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
            tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         }
         tempReal = u0 + tempUpper;
         u0 = u1;
         u1 = u2;
         u2 = u3;
         u3 = tempReal;
         tempReal = m0 + sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
         m0 = m1;
         m1 = m2;
         m2 = m3;
         m3 = tempReal;
         tempReal = l0 + tempLower;
         l0 = l1;
         l1 = l2;
         l2 = l3;
         l3 = tempReal;
      }
      return l0 + l1 + (l2 + l3);
   }

   private void accbandsStepImpl( AccbandsStream sp, double inHigh, double inLow, double inClose )
   {
      double tempUpper;
      double tempLower;
      double trailingUpper;
      double trailingLower;
      double tempReal;
      double flatTotal;
      double sumUpper;
      double sumMiddle;
      double sumLower;
      int ringPosL_trailingIdx;
      int ringCapL_trailingIdx;
      tempReal = inHigh + inLow;
      if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh) + Math.abs(inLow))) ) {
         tempReal = 4 * (inHigh - inLow) / tempReal;
         tempUpper = inHigh * (1 + tempReal);
         tempLower = inLow * (1 - tempReal);
      } else {
         tempUpper = inHigh;
         tempLower = inLow;
      }
      tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]))) ) {
         tempReal = 4 * (sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] - sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]) / tempReal;
         trailingUpper = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] * (1 + tempReal);
         trailingLower = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx] * (1 - tempReal);
      } else {
         trailingUpper = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx];
         trailingLower = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
      }
      sumUpper = sp.periodTotalUpper + (tempUpper - trailingUpper);
      sumMiddle = sp.periodTotalMiddle + (inClose - sp.ring_trailingIdx_inClose[sp.ringPos_trailingIdx]);
      sumLower = sp.periodTotalLower + (tempLower - trailingLower);
      sp.periodTotalUpper = sumUpper;
      sp.periodTotalMiddle = sumMiddle;
      sp.periodTotalLower = sumLower;
      sp.cur_outRealUpperBand = sumUpper / (double)sp.optInTimePeriod;
      sp.cur_outRealMiddleBand = sumMiddle / (double)sp.optInTimePeriod;
      sp.cur_outRealLowerBand = sumLower / (double)sp.optInTimePeriod;
      if( tempUpper <= tempLower ) {
         flatTotal = tempUpper * (double)sp.optInTimePeriod;
         if( Math.abs(sumUpper - flatTotal) + Math.abs(sumMiddle - flatTotal) + Math.abs(sumLower - flatTotal) <= 0.000000000004 * Math.abs(flatTotal) ) {
            sp.cur_outRealUpperBand = tempUpper;
            sp.cur_outRealMiddleBand = tempUpper;
            sp.cur_outRealLowerBand = tempUpper;
         }
      }
      ringCapL_trailingIdx = sp.ringCap_trailingIdx;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inHigh[ringPosL_trailingIdx] = inHigh;
      sp.ring_trailingIdx_inLow[ringPosL_trailingIdx] = inLow;
      sp.ring_trailingIdx_inClose[ringPosL_trailingIdx] = inClose;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private RetCode accbandsOpenImpl( AccbandsStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[], int outStride )
   {
      double periodTotalUpper;
      double periodTotalMiddle;
      double periodTotalLower;
      double tempUpper;
      double tempLower;
      double trailingUpper = 0;
      double trailingLower = 0;
      double tempReal = 0;
      double flatTotal = 0;
      double sumUpper = 0;
      double sumMiddle = 0;
      double sumLower = 0;
      double u0 = 0;
      double u1 = 0;
      double u2 = 0;
      double u3 = 0;
      double m0 = 0;
      double m1 = 0;
      double m2 = 0;
      double m3 = 0;
      double l0 = 0;
      double l1 = 0;
      double l2 = 0;
      double l3 = 0;
      int i;
      int j = 0;
      int outIdx;
      int trailingIdx;
      int lookbackTotal;
      int resumInterval;
      int barsUntilResum;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length || inClose.length != inHigh.length ) {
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
      lookbackTotal = smaLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      periodTotalUpper = 0.0;
      periodTotalMiddle = 0.0;
      periodTotalLower = 0.0;
      trailingIdx = startIdx - lookbackTotal;
      tempUpper = 0.0;
      tempLower = 0.0;
      i = trailingIdx;
      while( i <= startIdx ) {
         tempReal = inHigh[i] + inLow[i];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i]))) ) {
            tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
            tempUpper = inHigh[i] * (1 + tempReal);
            tempLower = inLow[i] * (1 - tempReal);
         } else {
            tempUpper = inHigh[i];
            tempLower = inLow[i];
         }
         periodTotalUpper += tempUpper;
         periodTotalLower += tempLower;
         periodTotalMiddle += inClose[i];
         i = i + 1;
      }
      outIdx = 0;
      outRealUpperBand[outIdx * outStride] = periodTotalUpper / (double)optInTimePeriod;
      outRealMiddleBand[outIdx * outStride] = periodTotalMiddle / (double)optInTimePeriod;
      outRealLowerBand[outIdx * outStride] = periodTotalLower / (double)optInTimePeriod;
      if( tempUpper <= tempLower ) {
         flatTotal = tempUpper * (double)optInTimePeriod;
         if( Math.abs(periodTotalUpper - flatTotal) + Math.abs(periodTotalMiddle - flatTotal) + Math.abs(periodTotalLower - flatTotal) <= 0.000000000004 * Math.abs(flatTotal) ) {
            outRealUpperBand[outIdx * outStride] = tempUpper;
            outRealMiddleBand[outIdx * outStride] = tempUpper;
            outRealLowerBand[outIdx * outStride] = tempUpper;
         }
      }
      outIdx += 1;
      resumInterval = 4096;
      while( resumInterval < 32 * optInTimePeriod ) {
         resumInterval <<= 1;
      }
      barsUntilResum = resumInterval;
      while( i <= endIdx ) {
         barsUntilResum -= 1;
         if( barsUntilResum <= 0 ) {
            barsUntilResum = resumInterval;
            tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
            if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[trailingIdx]) + Math.abs(inLow[trailingIdx]))) ) {
               tempReal = 4 * (inHigh[trailingIdx] - inLow[trailingIdx]) / tempReal;
               u3 = inHigh[trailingIdx] * (1 + tempReal);
               l3 = inLow[trailingIdx] * (1 - tempReal);
            } else {
               u3 = inHigh[trailingIdx];
               l3 = inLow[trailingIdx];
            }
            u0 = 0.0;
            u1 = 0.0;
            u2 = 0.0;
            m0 = 0.0;
            m1 = 0.0;
            m2 = 0.0;
            m3 = inClose[trailingIdx];
            l0 = 0.0;
            l1 = 0.0;
            l2 = 0.0;
            for( j = i - lookbackTotal; j < i; j += 1 ) {
               tempReal = inHigh[j] + inLow[j];
               if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[j]) + Math.abs(inLow[j]))) ) {
                  tempReal = 4 * (inHigh[j] - inLow[j]) / tempReal;
                  tempUpper = inHigh[j] * (1 + tempReal);
                  tempLower = inLow[j] * (1 - tempReal);
               } else {
                  tempUpper = inHigh[j];
                  tempLower = inLow[j];
               }
               tempReal = u0 + tempUpper;
               u0 = u1;
               u1 = u2;
               u2 = u3;
               u3 = tempReal;
               tempReal = m0 + inClose[j];
               m0 = m1;
               m1 = m2;
               m2 = m3;
               m3 = tempReal;
               tempReal = l0 + tempLower;
               l0 = l1;
               l1 = l2;
               l2 = l3;
               l3 = tempReal;
            }
            periodTotalUpper = u0 + u1 + (u2 + u3);
            periodTotalMiddle = m0 + m1 + (m2 + m3);
            periodTotalLower = l0 + l1 + (l2 + l3);
         }
         tempReal = inHigh[i] + inLow[i];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i]))) ) {
            tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
            tempUpper = inHigh[i] * (1 + tempReal);
            tempLower = inLow[i] * (1 - tempReal);
         } else {
            tempUpper = inHigh[i];
            tempLower = inLow[i];
         }
         tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[trailingIdx]) + Math.abs(inLow[trailingIdx]))) ) {
            tempReal = 4 * (inHigh[trailingIdx] - inLow[trailingIdx]) / tempReal;
            trailingUpper = inHigh[trailingIdx] * (1 + tempReal);
            trailingLower = inLow[trailingIdx] * (1 - tempReal);
         } else {
            trailingUpper = inHigh[trailingIdx];
            trailingLower = inLow[trailingIdx];
         }
         sumUpper = periodTotalUpper + (tempUpper - trailingUpper);
         sumMiddle = periodTotalMiddle + (inClose[i] - inClose[trailingIdx]);
         sumLower = periodTotalLower + (tempLower - trailingLower);
         periodTotalUpper = sumUpper;
         periodTotalMiddle = sumMiddle;
         periodTotalLower = sumLower;
         i = i + 1;
         trailingIdx = trailingIdx + 1;
         outRealUpperBand[outIdx * outStride] = sumUpper / (double)optInTimePeriod;
         outRealMiddleBand[outIdx * outStride] = sumMiddle / (double)optInTimePeriod;
         outRealLowerBand[outIdx * outStride] = sumLower / (double)optInTimePeriod;
         if( tempUpper <= tempLower ) {
            flatTotal = tempUpper * (double)optInTimePeriod;
            if( Math.abs(sumUpper - flatTotal) + Math.abs(sumMiddle - flatTotal) + Math.abs(sumLower - flatTotal) <= 0.000000000004 * Math.abs(flatTotal) ) {
               outRealUpperBand[outIdx * outStride] = tempUpper;
               outRealMiddleBand[outIdx * outStride] = tempUpper;
               outRealLowerBand[outIdx * outStride] = tempUpper;
            }
         }
         outIdx += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingIdx = i - trailingIdx;
      if( cap_trailingIdx < 1 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( cap_trailingIdx < (int)(lookbackTotal) ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inHigh = new double[allocN_trailingIdx];
      System.arraycopy(inHigh, historyLen - cap_trailingIdx, capRing_trailingIdx_inHigh, 0, cap_trailingIdx);
      double[] capRing_trailingIdx_inLow = new double[allocN_trailingIdx];
      System.arraycopy(inLow, historyLen - cap_trailingIdx, capRing_trailingIdx_inLow, 0, cap_trailingIdx);
      double[] capRing_trailingIdx_inClose = new double[allocN_trailingIdx];
      System.arraycopy(inClose, historyLen - cap_trailingIdx, capRing_trailingIdx_inClose, 0, cap_trailingIdx);
      sp.optInTimePeriod = optInTimePeriod;
      sp.periodTotalUpper = periodTotalUpper;
      sp.periodTotalMiddle = periodTotalMiddle;
      sp.periodTotalLower = periodTotalLower;
      sp.lookbackTotal = lookbackTotal;
      sp.resumIntervalMask = resumInterval - 1;
      sp.advancedCount = 0;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inHigh = capRing_trailingIdx_inHigh;
      sp.ring_trailingIdx_inLow = capRing_trailingIdx_inLow;
      sp.ring_trailingIdx_inClose = capRing_trailingIdx_inClose;
      sp.cur_outRealUpperBand = outRealUpperBand[(outNBElement.value - 1) * outStride];
      sp.cur_outRealMiddleBand = outRealMiddleBand[(outNBElement.value - 1) * outStride];
      sp.cur_outRealLowerBand = outRealLowerBand[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* accbandsOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   AccbandsStream accbandsOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      AccbandsStream sp = new AccbandsStream(this);
      RetCode retCode = accbandsOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ACCBANDS openAndFill", inHigh.length, startIdx, accbandsLookback(optInTimePeriod));
      }
      throw streamFailure("ACCBANDS openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind accbandsOpen (composition seam). */
   AccbandsStream accbandsOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod )
   {
      AccbandsStream sp = new AccbandsStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outRealUpperBand = new double[1];
      double[] sink_outRealMiddleBand = new double[1];
      double[] sink_outRealLowerBand = new double[1];
      RetCode retCode = accbandsOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         sp.runEvents();
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ACCBANDS open", inHigh.length, startIdx, accbandsLookback(optInTimePeriod));
      }
      throw streamFailure("ACCBANDS open", retCode);
   }
   /**
    * Open a live ACCBANDS stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#accbands} at that bar.
    * <p>The history must hold at least {@code accbandsLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public AccbandsStream accbandsOpen( double inHigh[], double inLow[], double inClose[], int optInTimePeriod )
   {
      requireArgument("ACCBANDS open", "inHigh", inHigh);
      requireHistory("ACCBANDS open", inHigh.length);
      requireArgument("ACCBANDS open", "inLow", inLow);
      requireArgument("ACCBANDS open", "inClose", inClose);
      requireHistoryLength("ACCBANDS open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("ACCBANDS open", "inClose", inClose.length, inHigh.length);
      return accbandsOpenInternal(inHigh, inLow, inClose, 0, optInTimePeriod);
   }
   /**
    * {@link Core#accbandsOpen} that also fills the output array(s) bit-identically
    * to {@link Core#accbands} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link AccbandsStream#outRange()}.
    */
   public AccbandsStream accbandsOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      requireArgument("ACCBANDS openAndFill", "inHigh", inHigh);
      requireHistory("ACCBANDS openAndFill", inHigh.length);
      requireArgument("ACCBANDS openAndFill", "inLow", inLow);
      requireArgument("ACCBANDS openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("ACCBANDS openAndFill", inHigh.length, accbandsLookback(optInTimePeriod));
      requireHistoryLength("ACCBANDS openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("ACCBANDS openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("ACCBANDS openAndFill", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("ACCBANDS openAndFill", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("ACCBANDS openAndFill", "outRealLowerBand", outRealLowerBand, guardOutLen);
      if( outRealUpperBand == inHigh || outRealUpperBand == inLow || outRealUpperBand == inClose || outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == inHigh || outRealMiddleBand == inLow || outRealMiddleBand == inClose || outRealMiddleBand == outRealLowerBand || outRealLowerBand == inHigh || outRealLowerBand == inLow || outRealLowerBand == inClose ) {
         throw streamFailure("ACCBANDS openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return accbandsOpenAndFillInternal(inHigh, inLow, inClose, 0, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
   }
