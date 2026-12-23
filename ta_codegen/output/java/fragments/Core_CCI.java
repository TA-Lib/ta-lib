/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AF       Alexander Trufanov (github @trufanov-nok)
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  031202 MF     Template creation.
 *  052603 MF     Port to managed C++. Change to use CIRCBUF macros.
 *  061704 MF     Lower limit for period to 2, and correct algorithm
 *                to avoid cummulative error when value are close to
 *                the floating point epsilon.
 *  070626 AF,CC  Guard the final division with TA_IS_ZERO instead of an exact
 *                "!= 0.0" check: identical prices over the period leave
 *                sub-epsilon residue that the exact check divided into a
 *                spurious value (issue #7 / SF bug #107). Now returns 0.0.
 *  082326 MF,CC  Fix #253. Scale that flatness test to the window's own price
 *                level: the fixed band zeroed the whole output for any
 *                instrument quoted small enough to fall under it.
 *  090626 MF,CC  Fix #395. Test the divisor itself, not just the deviation it
 *                scales: `0.015*tempReal2` underflows to 0.0 on a denormal
 *                price the deviation's own band still calls "not flat", and
 *                the division returned +/-Inf under TA_SUCCESS.
 *  092826 MF,CC  Sum the window around the slot just stored, taking it from
 *                lastValue: a wide load over that slot waited for the store
 *                (#455). Same order, same values.
 *  102626 MF,CC  The window average is a running sum, rebuilt every period
 *                and whenever it falls well below its peak or an
 *                identical-price window holds a changed sum (#560).
 *  120126 MF,CC  A non-finite sum is rebuilt at once, so a NaN or Inf bar spoils
 *                no output after it leaves the window (#632).
 *  122026 MF,CC  Fix #747. An identical-price window's sum is its price times the
 *                period: a plain sum's residue grew with the period and passed
 *                the flatness band from a period of about 360.
 *  122126 MF,CC  A window where no typical price moved by more than rounding
 *                from the one before is 0: prices equal on paper but an ulp
 *                apart left a residue above the band at long periods.
 */

   /**
    * Number of leading input bars {@link Core#cci} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the averaging/deviation window
    *        (default 14; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int cciLookback( int optInTimePeriod )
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
    * computed it a chart draws one output of {@link Core#cci}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the averaging/deviation window
    *        (default 14; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int cciDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( cciLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode cciImpl( int startIdx,
                    int endIdx,
                    double inHigh[],
                    double inLow[],
                    double inClose[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double tempReal;
      double tempReal2;
      double tempReal3;
      double theAverage;
      double lastValue;
      double periodTotal;
      double periodPeak;
      double prevValue;
      double periodReal;
      int i;
      int j;
      int k;
      int m;
      int outIdx;
      int lookbackTotal;
      int flatRun;
      double[] circBuffer;
      int circBuffer_Idx = 0;
      int maxIdx_circBuffer;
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
      /* This ptr will points on a circular buffer of
       * at least "optInTimePeriod" element.
       */
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = optInTimePeriod - 1;
      periodReal = optInTimePeriod;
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
      /* Allocate a circular buffer equal to the requested
       * period.
       */
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      circBuffer = new double[optInTimePeriod];
      maxIdx_circBuffer = (optInTimePeriod)-1;
      circBuffer_Idx = 0;
      /* Do the MA calculation using tight loops. */
      /* Add-up the initial period, except for the last value.
       * Fill up the circular buffer at the same time.
       */
      i = startIdx - lookbackTotal;
      if( optInTimePeriod > 1 ) {
         while( i < startIdx ) {
            circBuffer[circBuffer_Idx] = (inHigh[i] + inLow[i] + inClose[i]) / 3;
            i += 1;
            circBuffer_Idx++;
            if( circBuffer_Idx > maxIdx_circBuffer ) { circBuffer_Idx = 0; }
         }
      }
      /* The run of bars equal to the one before them, ending on the last bar
       * filled above.
       */
      prevValue = (inHigh[startIdx - 1] + inLow[startIdx - 1] + inClose[startIdx - 1]) / 3;
      flatRun = 0;
      k = startIdx - 1;
      while( k > startIdx - lookbackTotal && (inHigh[k - 1] + inLow[k - 1] + inClose[k - 1]) / 3 == prevValue ) {
         flatRun += 1;
         k -= 1;
      }
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows the inReal and
       * outReal to be the same buffer.
       */
      outIdx = 0;
      periodTotal = 0.0;
      periodPeak = 0.0;
      do {
         lastValue = (inHigh[i] + inLow[i] + inClose[i]) / 3;
         if( lastValue == prevValue ) {
            if( flatRun < optInTimePeriod ) {
               flatRun += 1;
            }
         } else {
            flatRun = 0;
         }
         /* A running sum carries the rounding of every bar it took and gave
          * back, at the scale of the sum when it did. The full pass on the bar
          * that stores into the last slot, and whenever the sum falls below 2/3
          * of the largest it held since the last pass, keeps that rounding at the
          * scale of the current window. An identical-price window's sum is its
          * price times the period instead: the residue of a plain sum of N equal
          * prices grows with N, and from about N = 360 the flatness band applied
          * to the deviation below no longer absorbs it. That sum takes the price of
          * the bar before, equal on a flat bar, so the average does not wait on
          * this bar's price.
          * Keep the peak test negated: a NaN sum must take the full pass too.
          */
         if( circBuffer_Idx != optInTimePeriod - 1 && lastValue != circBuffer[circBuffer_Idx] ) {
            periodTotal += lastValue - circBuffer[circBuffer_Idx];
         }
         circBuffer[circBuffer_Idx] = lastValue;
         tempReal = Math.abs(periodTotal);
         periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
         if( flatRun >= optInTimePeriod - 1 ) {
            periodTotal = prevValue * periodReal;
            periodPeak = Math.abs(periodTotal);
            theAverage = periodTotal / periodReal;
         } else if( circBuffer_Idx == optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal) ) {
            tempReal = 0;
            for( j = 0; j < circBuffer_Idx; j += 1 ) {
               tempReal += circBuffer[j];
            }
            tempReal += lastValue;
            for( j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1 ) {
               tempReal += circBuffer[j];
            }
            periodTotal = tempReal;
            periodPeak = Math.abs(tempReal);
            theAverage = tempReal / periodReal;
         } else {
            theAverage = periodTotal / periodReal;
         }
         prevValue = lastValue;
         /* Do the summation of the ABS(TypePrice-average)
          * for the whole period, then its mean.
          */
         tempReal2 = 0;
         for( j = 0; j < circBuffer_Idx; j += 1 ) {
            tempReal2 += Math.abs(circBuffer[j] - theAverage);
         }
         tempReal2 += Math.abs(lastValue - theAverage);
         for( j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1 ) {
            tempReal2 += Math.abs(circBuffer[j] - theAverage);
         }
         tempReal2 /= periodReal;
         /* And finally, the CCI... */
         tempReal = lastValue - theAverage;
         /* The third test is the divisor itself, and it is not implied by the
          * second: the deviation's band is RELATIVE and the product's underflow is
          * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
          * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
          * flatness question is already answered above, and this one is only
          * asking whether the value the division uses exists.
          *
          * The first two tests are relative to the window's own price level (#253).
          * They ask "is this window flat?", and flatness is a property of the
          * prices relative to each other -- but a deviation carries the quote
          * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
          * every window of an instrument quoted below it and zeroed the whole
          * output. The band is still wide enough (~90 ulp of the average) to
          * absorb the sub-epsilon residue an identical-price window leaves in the
          * average, which is what it was widened for in the first place (#7).
          * That residue grows with the period and the band does not, so a window
          * of bars within the band of each other is answered by the scan below.
          */
         tempReal3 = Math.abs(theAverage);
         /* Test this bar's own deviation first: on a flat window it settles the
          * output without waiting on the mean deviation.
          * The gate on the mean deviation must hold that of every window whose
          * bars are each within the band of the one before, or such a window
          * keeps its residue as its value. Keep it wider than the band: a window
          * inside the band but above the gate would divide instead of returning 0.
          */
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3)) ) {
            k = 1;
            if( tempReal2 <= 0.00000000000002 * periodReal * tempReal3 ) {
               k = 0;
               if( !(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3)) ) {
                  for( m = 1; m < optInTimePeriod; m += 1 ) {
                     if( m != circBuffer_Idx + 1 && !(Math.abs(circBuffer[m] - circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[m]))) ) {
                        k += 1;
                     }
                  }
                  if( circBuffer_Idx + 1 != optInTimePeriod && !(Math.abs(circBuffer[0] - circBuffer[optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[0]))) ) {
                     k += 1;
                  }
               }
            }
            if( k != 0 && 0.015 * tempReal2 != 0.0 ) {
               outReal[outIdx++] = tempReal / (0.015 * tempReal2);
            } else {
               outReal[outIdx++] = 0.0;
            }
         } else {
            outReal[outIdx++] = 0.0;
         }
         /* Move forward the circular buffer indexes. */
         circBuffer_Idx++;
         if( circBuffer_Idx > maxIdx_circBuffer ) { circBuffer_Idx = 0; }
         i += 1;
      } while( i <= endIdx );
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Free the circular buffer if it was dynamically allocated. */
      return RetCode.SUCCESS ;
   }
   RetCode cciImpl( int startIdx,
                    int endIdx,
                    float inHigh[],
                    float inLow[],
                    float inClose[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      double tempReal;
      double tempReal2;
      double tempReal3;
      double theAverage;
      double lastValue;
      double periodTotal;
      double periodPeak;
      double prevValue;
      double periodReal;
      int i;
      int j;
      int k;
      int m;
      int outIdx;
      int lookbackTotal;
      int flatRun;
      double[] circBuffer;
      int circBuffer_Idx = 0;
      int maxIdx_circBuffer;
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
      lookbackTotal = optInTimePeriod - 1;
      periodReal = optInTimePeriod;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      circBuffer = new double[optInTimePeriod];
      maxIdx_circBuffer = (optInTimePeriod)-1;
      circBuffer_Idx = 0;
      i = startIdx - lookbackTotal;
      if( optInTimePeriod > 1 ) {
         while( i < startIdx ) {
            circBuffer[circBuffer_Idx] = ((double)inHigh[i] + (double)inLow[i] + (double)inClose[i]) / 3;
            i += 1;
            circBuffer_Idx++;
            if( circBuffer_Idx > maxIdx_circBuffer ) { circBuffer_Idx = 0; }
         }
      }
      prevValue = ((double)inHigh[startIdx - 1] + (double)inLow[startIdx - 1] + (double)inClose[startIdx - 1]) / 3;
      flatRun = 0;
      k = startIdx - 1;
      while( k > startIdx - lookbackTotal && ((double)inHigh[k - 1] + (double)inLow[k - 1] + (double)inClose[k - 1]) / 3 == prevValue ) {
         flatRun += 1;
         k -= 1;
      }
      outIdx = 0;
      periodTotal = 0.0;
      periodPeak = 0.0;
      do {
         lastValue = ((double)inHigh[i] + (double)inLow[i] + (double)inClose[i]) / 3;
         if( lastValue == prevValue ) {
            if( flatRun < optInTimePeriod ) {
               flatRun += 1;
            }
         } else {
            flatRun = 0;
         }
         if( circBuffer_Idx != optInTimePeriod - 1 && lastValue != circBuffer[circBuffer_Idx] ) {
            periodTotal += lastValue - circBuffer[circBuffer_Idx];
         }
         circBuffer[circBuffer_Idx] = lastValue;
         tempReal = Math.abs(periodTotal);
         periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
         if( flatRun >= optInTimePeriod - 1 ) {
            periodTotal = prevValue * periodReal;
            periodPeak = Math.abs(periodTotal);
            theAverage = periodTotal / periodReal;
         } else if( circBuffer_Idx == optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal) ) {
            tempReal = 0;
            for( j = 0; j < circBuffer_Idx; j += 1 ) {
               tempReal += circBuffer[j];
            }
            tempReal += lastValue;
            for( j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1 ) {
               tempReal += circBuffer[j];
            }
            periodTotal = tempReal;
            periodPeak = Math.abs(tempReal);
            theAverage = tempReal / periodReal;
         } else {
            theAverage = periodTotal / periodReal;
         }
         prevValue = lastValue;
         tempReal2 = 0;
         for( j = 0; j < circBuffer_Idx; j += 1 ) {
            tempReal2 += Math.abs(circBuffer[j] - theAverage);
         }
         tempReal2 += Math.abs(lastValue - theAverage);
         for( j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1 ) {
            tempReal2 += Math.abs(circBuffer[j] - theAverage);
         }
         tempReal2 /= periodReal;
         tempReal = lastValue - theAverage;
         tempReal3 = Math.abs(theAverage);
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3)) ) {
            k = 1;
            if( tempReal2 <= 0.00000000000002 * periodReal * tempReal3 ) {
               k = 0;
               if( !(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3)) ) {
                  for( m = 1; m < optInTimePeriod; m += 1 ) {
                     if( m != circBuffer_Idx + 1 && !(Math.abs(circBuffer[m] - circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[m]))) ) {
                        k += 1;
                     }
                  }
                  if( circBuffer_Idx + 1 != optInTimePeriod && !(Math.abs(circBuffer[0] - circBuffer[optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[0]))) ) {
                     k += 1;
                  }
               }
            }
            if( k != 0 && 0.015 * tempReal2 != 0.0 ) {
               outReal[outIdx++] = tempReal / (0.015 * tempReal2);
            } else {
               outReal[outIdx++] = 0.0;
            }
         } else {
            outReal[outIdx++] = 0.0;
         }
         circBuffer_Idx++;
         if( circBuffer_Idx > maxIdx_circBuffer ) { circBuffer_Idx = 0; }
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Commodity Channel Index: measures the current typical price relative to
    * its simple moving average, scaled by mean absolute deviation. Momentum
    * oscillator flagging overbought/oversold extremes. CCI &gt; +100
    * overbought; CCI &lt; -100 oversold.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/cci">ta-lib.org/functions/cci</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#cciLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Number of bars in the averaging/deviation window
    *        (default 14; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal CCI value per bar. Must hold at least
    *        {@code endIdx - max(startIdx, cciLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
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
    * @see Core#typprice
    * @see Core#sma
    */
   public OutRange cci( int startIdx,
                        int endIdx,
                        double inHigh[],
                        double inLow[],
                        double inClose[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("CCI", startIdx, endIdx);
      int guardStart = clampedStart("CCI", startIdx, cciLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("CCI", "inHigh", inHigh, guardInLen);
      requireLength("CCI", "inLow", inLow, guardInLen);
      requireLength("CCI", "inClose", inClose, guardInLen);
      requireLength("CCI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = cciImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("CCI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Commodity Channel Index: measures the current typical price relative to
    * its simple moving average, scaled by mean absolute deviation. Momentum
    * oscillator flagging overbought/oversold extremes. CCI &gt; +100
    * overbought; CCI &lt; -100 oversold.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/cci">ta-lib.org/functions/cci</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#cciLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Number of bars in the averaging/deviation window
    *        (default 14; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal CCI value per bar. Must hold at least
    *        {@code endIdx - max(startIdx, cciLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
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
    * @see Core#typprice
    * @see Core#sma
    */
   public OutRange cci( int startIdx,
                        int endIdx,
                        float inHigh[],
                        float inLow[],
                        float inClose[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("CCI", startIdx, endIdx);
      int guardStart = clampedStart("CCI", startIdx, cciLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("CCI", "inHigh", inHigh, guardInLen);
      requireLength("CCI", "inLow", inLow, guardInLen);
      requireLength("CCI", "inClose", inClose, guardInLen);
      requireLength("CCI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = cciImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("CCI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live CCI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#cci} over the same series.
    * Open with {@link Core#cciOpen}; there is no close — the handle is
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
   public static final class CciStream {
      private Core core;
      private int optInTimePeriod;
      private double periodTotal;
      private double periodPeak;
      private double prevValue;
      private double periodReal;
      private int flatRun;
      private int circBuffer_Idx;
      private int maxIdx_circBuffer;
      private double[] cb_circBuffer;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private CciStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#cci} reports over the same bars: the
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
            throw failure("CCI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private CciStream( CciStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.periodTotal = other.periodTotal;
         this.periodPeak = other.periodPeak;
         this.prevValue = other.prevValue;
         this.periodReal = other.periodReal;
         this.flatRun = other.flatRun;
         this.circBuffer_Idx = other.circBuffer_Idx;
         this.maxIdx_circBuffer = other.maxIdx_circBuffer;
         this.cb_circBuffer = other.cb_circBuffer.clone();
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
            throw failure("CCI update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("CCI update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         core.cciStepImpl(this, inHigh, inLow, inClose);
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
            throw nonFiniteBar("CCI peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         CciStream sp = this;
         double tempReal;
         double tempReal2;
         double tempReal3;
         double theAverage;
         double lastValue;
         int j;
         int k;
         int m;
         double cur_outReal;
         int flatRun = sp.flatRun;
         double periodPeak = sp.periodPeak;
         double periodTotal = sp.periodTotal;
         double prevValue = sp.prevValue;
         int pkSlot0;
         double pkVal0;
         lastValue = (inHigh + inLow + inClose) / 3;
         if( lastValue == prevValue ) {
            if( flatRun < sp.optInTimePeriod ) {
               flatRun += 1;
            }
         } else {
            flatRun = 0;
         }
         /* A running sum carries the rounding of every bar it took and gave
          * back, at the scale of the sum when it did. The full pass on the bar
          * that stores into the last slot, and whenever the sum falls below 2/3
          * of the largest it held since the last pass, keeps that rounding at the
          * scale of the current window. An identical-price window's sum is its
          * price times the period instead: the residue of a plain sum of N equal
          * prices grows with N, and from about N = 360 the flatness band applied
          * to the deviation below no longer absorbs it. That sum takes the price of
          * the bar before, equal on a flat bar, so the average does not wait on
          * this bar's price.
          * Keep the peak test negated: a NaN sum must take the full pass too.
          */
         if( sp.circBuffer_Idx != sp.optInTimePeriod - 1 && lastValue != sp.cb_circBuffer[sp.circBuffer_Idx] ) {
            periodTotal += lastValue - sp.cb_circBuffer[sp.circBuffer_Idx];
         }
         pkSlot0 = sp.circBuffer_Idx;
         pkVal0 = lastValue;
         tempReal = Math.abs(periodTotal);
         periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
         if( flatRun >= sp.optInTimePeriod - 1 ) {
            periodTotal = prevValue * sp.periodReal;
            periodPeak = Math.abs(periodTotal);
            theAverage = periodTotal / sp.periodReal;
         } else if( sp.circBuffer_Idx == sp.optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal) ) {
            tempReal = 0;
            for( j = 0; j < sp.circBuffer_Idx; j += 1 ) {
               tempReal += sp.cb_circBuffer[j];
            }
            tempReal += lastValue;
            for( j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1 ) {
               tempReal += sp.cb_circBuffer[j];
            }
            periodPeak = Math.abs(tempReal);
            theAverage = tempReal / sp.periodReal;
         } else {
            theAverage = periodTotal / sp.periodReal;
         }
         /* Do the summation of the ABS(TypePrice-average)
          * for the whole period, then its mean.
          */
         tempReal2 = 0;
         for( j = 0; j < sp.circBuffer_Idx; j += 1 ) {
            tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
         }
         tempReal2 += Math.abs(lastValue - theAverage);
         for( j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1 ) {
            tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
         }
         tempReal2 /= sp.periodReal;
         /* And finally, the CCI... */
         tempReal = lastValue - theAverage;
         /* The third test is the divisor itself, and it is not implied by the
          * second: the deviation's band is RELATIVE and the product's underflow is
          * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
          * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
          * flatness question is already answered above, and this one is only
          * asking whether the value the division uses exists.
          *
          * The first two tests are relative to the window's own price level (#253).
          * They ask "is this window flat?", and flatness is a property of the
          * prices relative to each other -- but a deviation carries the quote
          * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
          * every window of an instrument quoted below it and zeroed the whole
          * output. The band is still wide enough (~90 ulp of the average) to
          * absorb the sub-epsilon residue an identical-price window leaves in the
          * average, which is what it was widened for in the first place (#7).
          * That residue grows with the period and the band does not, so a window
          * of bars within the band of each other is answered by the scan below.
          */
         tempReal3 = Math.abs(theAverage);
         /* Test this bar's own deviation first: on a flat window it settles the
          * output without waiting on the mean deviation.
          * The gate on the mean deviation must hold that of every window whose
          * bars are each within the band of the one before, or such a window
          * keeps its residue as its value. Keep it wider than the band: a window
          * inside the band but above the gate would divide instead of returning 0.
          */
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3)) ) {
            k = 1;
            if( tempReal2 <= 0.00000000000002 * sp.periodReal * tempReal3 ) {
               k = 0;
               if( !(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3)) ) {
                  for( m = 1; m < sp.optInTimePeriod; m += 1 ) {
                     if( m != sp.circBuffer_Idx + 1 && !(Math.abs(((m != pkSlot0) ? sp.cb_circBuffer[m] : pkVal0) - ((m - 1 != pkSlot0) ? sp.cb_circBuffer[m - 1] : pkVal0)) <= 0.00000000000001 * (Math.abs((m != pkSlot0) ? sp.cb_circBuffer[m] : pkVal0))) ) {
                        k += 1;
                     }
                  }
                  if( sp.circBuffer_Idx + 1 != sp.optInTimePeriod && !(Math.abs(((0 != pkSlot0) ? sp.cb_circBuffer[0] : pkVal0) - ((sp.optInTimePeriod - 1 != pkSlot0) ? sp.cb_circBuffer[sp.optInTimePeriod - 1] : pkVal0)) <= 0.00000000000001 * (Math.abs((0 != pkSlot0) ? sp.cb_circBuffer[0] : pkVal0))) ) {
                     k += 1;
                  }
               }
            }
            if( k != 0 && 0.015 * tempReal2 != 0.0 ) {
               cur_outReal = tempReal / (0.015 * tempReal2);
            } else {
               cur_outReal = 0.0;
            }
         } else {
            cur_outReal = 0.0;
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
      public CciStream clone() {
         return new CciStream(this);
      }
   }
   private void cciStepImpl( CciStream sp, double inHigh, double inLow, double inClose )
   {
      double tempReal;
      double tempReal2;
      double tempReal3;
      double theAverage;
      double lastValue;
      int j;
      int k;
      int m;
      lastValue = (inHigh + inLow + inClose) / 3;
      if( lastValue == sp.prevValue ) {
         if( sp.flatRun < sp.optInTimePeriod ) {
            sp.flatRun += 1;
         }
      } else {
         sp.flatRun = 0;
      }
      /* A running sum carries the rounding of every bar it took and gave
       * back, at the scale of the sum when it did. The full pass on the bar
       * that stores into the last slot, and whenever the sum falls below 2/3
       * of the largest it held since the last pass, keeps that rounding at the
       * scale of the current window. An identical-price window's sum is its
       * price times the period instead: the residue of a plain sum of N equal
       * prices grows with N, and from about N = 360 the flatness band applied
       * to the deviation below no longer absorbs it. That sum takes the price of
       * the bar before, equal on a flat bar, so the average does not wait on
       * this bar's price.
       * Keep the peak test negated: a NaN sum must take the full pass too.
       */
      if( sp.circBuffer_Idx != sp.optInTimePeriod - 1 && lastValue != sp.cb_circBuffer[sp.circBuffer_Idx] ) {
         sp.periodTotal += lastValue - sp.cb_circBuffer[sp.circBuffer_Idx];
      }
      sp.cb_circBuffer[sp.circBuffer_Idx] = lastValue;
      tempReal = Math.abs(sp.periodTotal);
      sp.periodPeak = (tempReal > sp.periodPeak) ? tempReal : sp.periodPeak;
      if( sp.flatRun >= sp.optInTimePeriod - 1 ) {
         sp.periodTotal = sp.prevValue * sp.periodReal;
         sp.periodPeak = Math.abs(sp.periodTotal);
         theAverage = sp.periodTotal / sp.periodReal;
      } else if( sp.circBuffer_Idx == sp.optInTimePeriod - 1 || !(sp.periodPeak <= 1.5 * tempReal) ) {
         tempReal = 0;
         for( j = 0; j < sp.circBuffer_Idx; j += 1 ) {
            tempReal += sp.cb_circBuffer[j];
         }
         tempReal += lastValue;
         for( j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1 ) {
            tempReal += sp.cb_circBuffer[j];
         }
         sp.periodTotal = tempReal;
         sp.periodPeak = Math.abs(tempReal);
         theAverage = tempReal / sp.periodReal;
      } else {
         theAverage = sp.periodTotal / sp.periodReal;
      }
      sp.prevValue = lastValue;
      /* Do the summation of the ABS(TypePrice-average)
       * for the whole period, then its mean.
       */
      tempReal2 = 0;
      for( j = 0; j < sp.circBuffer_Idx; j += 1 ) {
         tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
      }
      tempReal2 += Math.abs(lastValue - theAverage);
      for( j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1 ) {
         tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
      }
      tempReal2 /= sp.periodReal;
      /* And finally, the CCI... */
      tempReal = lastValue - theAverage;
      /* The third test is the divisor itself, and it is not implied by the
       * second: the deviation's band is RELATIVE and the product's underflow is
       * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
       * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
       * flatness question is already answered above, and this one is only
       * asking whether the value the division uses exists.
       *
       * The first two tests are relative to the window's own price level (#253).
       * They ask "is this window flat?", and flatness is a property of the
       * prices relative to each other -- but a deviation carries the quote
       * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
       * every window of an instrument quoted below it and zeroed the whole
       * output. The band is still wide enough (~90 ulp of the average) to
       * absorb the sub-epsilon residue an identical-price window leaves in the
       * average, which is what it was widened for in the first place (#7).
       * That residue grows with the period and the band does not, so a window
       * of bars within the band of each other is answered by the scan below.
       */
      tempReal3 = Math.abs(theAverage);
      /* Test this bar's own deviation first: on a flat window it settles the
       * output without waiting on the mean deviation.
       * The gate on the mean deviation must hold that of every window whose
       * bars are each within the band of the one before, or such a window
       * keeps its residue as its value. Keep it wider than the band: a window
       * inside the band but above the gate would divide instead of returning 0.
       */
      if( !(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3)) ) {
         k = 1;
         if( tempReal2 <= 0.00000000000002 * sp.periodReal * tempReal3 ) {
            k = 0;
            if( !(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3)) ) {
               for( m = 1; m < sp.optInTimePeriod; m += 1 ) {
                  if( m != sp.circBuffer_Idx + 1 && !(Math.abs(sp.cb_circBuffer[m] - sp.cb_circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(sp.cb_circBuffer[m]))) ) {
                     k += 1;
                  }
               }
               if( sp.circBuffer_Idx + 1 != sp.optInTimePeriod && !(Math.abs(sp.cb_circBuffer[0] - sp.cb_circBuffer[sp.optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(sp.cb_circBuffer[0]))) ) {
                  k += 1;
               }
            }
         }
         if( k != 0 && 0.015 * tempReal2 != 0.0 ) {
            sp.cur_outReal = tempReal / (0.015 * tempReal2);
         } else {
            sp.cur_outReal = 0.0;
         }
      } else {
         sp.cur_outReal = 0.0;
      }
      /* Move forward the circular buffer indexes. */
      sp.circBuffer_Idx = sp.circBuffer_Idx + 1;
      if( sp.circBuffer_Idx > sp.maxIdx_circBuffer ) {
         sp.circBuffer_Idx = 0;
      }
   }
   private RetCode cciOpenImpl( CciStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double tempReal = 0;
      double tempReal2 = 0;
      double tempReal3 = 0;
      double theAverage = 0;
      double lastValue = 0;
      double periodTotal;
      double periodPeak;
      double prevValue;
      double periodReal;
      int i;
      int j = 0;
      int k;
      int m = 0;
      int outIdx;
      int lookbackTotal;
      int flatRun;
      double[] circBuffer;
      int circBuffer_Idx = 0;
      int maxIdx_circBuffer = 0;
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
      /* This ptr will points on a circular buffer of
       * at least "optInTimePeriod" element.
       */
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = optInTimePeriod - 1;
      periodReal = optInTimePeriod;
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
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      /* Allocate a circular buffer equal to the requested
       * period.
       */
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      circBuffer = new double[optInTimePeriod];
      maxIdx_circBuffer = (optInTimePeriod)-1;
      circBuffer_Idx = 0;
      /* Do the MA calculation using tight loops. */
      /* Add-up the initial period, except for the last value.
       * Fill up the circular buffer at the same time.
       */
      i = startIdx - lookbackTotal;
      if( optInTimePeriod > 1 ) {
         while( i < startIdx ) {
            circBuffer[circBuffer_Idx] = (inHigh[i] + inLow[i] + inClose[i]) / 3;
            i += 1;
            circBuffer_Idx++;
            if( circBuffer_Idx > maxIdx_circBuffer ) { circBuffer_Idx = 0; }
         }
      }
      /* The run of bars equal to the one before them, ending on the last bar
       * filled above.
       */
      prevValue = (inHigh[startIdx - 1] + inLow[startIdx - 1] + inClose[startIdx - 1]) / 3;
      flatRun = 0;
      k = startIdx - 1;
      while( k > startIdx - lookbackTotal && (inHigh[k - 1] + inLow[k - 1] + inClose[k - 1]) / 3 == prevValue ) {
         flatRun += 1;
         k -= 1;
      }
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows the inReal and
       * outReal to be the same buffer.
       */
      outIdx = 0;
      periodTotal = 0.0;
      periodPeak = 0.0;
      do {
         lastValue = (inHigh[i] + inLow[i] + inClose[i]) / 3;
         if( lastValue == prevValue ) {
            if( flatRun < optInTimePeriod ) {
               flatRun += 1;
            }
         } else {
            flatRun = 0;
         }
         /* A running sum carries the rounding of every bar it took and gave
          * back, at the scale of the sum when it did. The full pass on the bar
          * that stores into the last slot, and whenever the sum falls below 2/3
          * of the largest it held since the last pass, keeps that rounding at the
          * scale of the current window. An identical-price window's sum is its
          * price times the period instead: the residue of a plain sum of N equal
          * prices grows with N, and from about N = 360 the flatness band applied
          * to the deviation below no longer absorbs it. That sum takes the price of
          * the bar before, equal on a flat bar, so the average does not wait on
          * this bar's price.
          * Keep the peak test negated: a NaN sum must take the full pass too.
          */
         if( circBuffer_Idx != optInTimePeriod - 1 && lastValue != circBuffer[circBuffer_Idx] ) {
            periodTotal += lastValue - circBuffer[circBuffer_Idx];
         }
         circBuffer[circBuffer_Idx] = lastValue;
         tempReal = Math.abs(periodTotal);
         periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
         if( flatRun >= optInTimePeriod - 1 ) {
            periodTotal = prevValue * periodReal;
            periodPeak = Math.abs(periodTotal);
            theAverage = periodTotal / periodReal;
         } else if( circBuffer_Idx == optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal) ) {
            tempReal = 0;
            for( j = 0; j < circBuffer_Idx; j += 1 ) {
               tempReal += circBuffer[j];
            }
            tempReal += lastValue;
            for( j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1 ) {
               tempReal += circBuffer[j];
            }
            periodTotal = tempReal;
            periodPeak = Math.abs(tempReal);
            theAverage = tempReal / periodReal;
         } else {
            theAverage = periodTotal / periodReal;
         }
         prevValue = lastValue;
         /* Do the summation of the ABS(TypePrice-average)
          * for the whole period, then its mean.
          */
         tempReal2 = 0;
         for( j = 0; j < circBuffer_Idx; j += 1 ) {
            tempReal2 += Math.abs(circBuffer[j] - theAverage);
         }
         tempReal2 += Math.abs(lastValue - theAverage);
         for( j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1 ) {
            tempReal2 += Math.abs(circBuffer[j] - theAverage);
         }
         tempReal2 /= periodReal;
         /* And finally, the CCI... */
         tempReal = lastValue - theAverage;
         /* The third test is the divisor itself, and it is not implied by the
          * second: the deviation's band is RELATIVE and the product's underflow is
          * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
          * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
          * flatness question is already answered above, and this one is only
          * asking whether the value the division uses exists.
          *
          * The first two tests are relative to the window's own price level (#253).
          * They ask "is this window flat?", and flatness is a property of the
          * prices relative to each other -- but a deviation carries the quote
          * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
          * every window of an instrument quoted below it and zeroed the whole
          * output. The band is still wide enough (~90 ulp of the average) to
          * absorb the sub-epsilon residue an identical-price window leaves in the
          * average, which is what it was widened for in the first place (#7).
          * That residue grows with the period and the band does not, so a window
          * of bars within the band of each other is answered by the scan below.
          */
         tempReal3 = Math.abs(theAverage);
         /* Test this bar's own deviation first: on a flat window it settles the
          * output without waiting on the mean deviation.
          * The gate on the mean deviation must hold that of every window whose
          * bars are each within the band of the one before, or such a window
          * keeps its residue as its value. Keep it wider than the band: a window
          * inside the band but above the gate would divide instead of returning 0.
          */
         if( !(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3)) ) {
            k = 1;
            if( tempReal2 <= 0.00000000000002 * periodReal * tempReal3 ) {
               k = 0;
               if( !(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3)) ) {
                  for( m = 1; m < optInTimePeriod; m += 1 ) {
                     if( m != circBuffer_Idx + 1 && !(Math.abs(circBuffer[m] - circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[m]))) ) {
                        k += 1;
                     }
                  }
                  if( circBuffer_Idx + 1 != optInTimePeriod && !(Math.abs(circBuffer[0] - circBuffer[optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[0]))) ) {
                     k += 1;
                  }
               }
            }
            if( k != 0 && 0.015 * tempReal2 != 0.0 ) {
               outReal[outIdx++ * outStride] = tempReal / (0.015 * tempReal2);
            } else {
               outReal[outIdx++ * outStride] = 0.0;
            }
         } else {
            outReal[outIdx++ * outStride] = 0.0;
         }
         /* Move forward the circular buffer indexes. */
         circBuffer_Idx++;
         if( circBuffer_Idx > maxIdx_circBuffer ) { circBuffer_Idx = 0; }
         i += 1;
      } while( i <= endIdx );
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Free the circular buffer if it was dynamically allocated. */
      /* Capture the live batch state into the handle. */
      int capCb_circBuffer = maxIdx_circBuffer + 1;
      if( capCb_circBuffer > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.periodTotal = periodTotal;
      sp.periodPeak = periodPeak;
      sp.prevValue = prevValue;
      sp.periodReal = periodReal;
      sp.flatRun = flatRun;
      sp.circBuffer_Idx = circBuffer_Idx;
      sp.maxIdx_circBuffer = maxIdx_circBuffer;
      sp.cb_circBuffer = circBuffer;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* cciOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   CciStream cciOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      CciStream sp = new CciStream(this);
      RetCode retCode = cciOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("CCI openAndFill", inHigh.length, startIdx, cciLookback(optInTimePeriod));
      }
      throw streamFailure("CCI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind cciOpen (composition seam). */
   CciStream cciOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod )
   {
      CciStream sp = new CciStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = cciOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("CCI open", inHigh.length, startIdx, cciLookback(optInTimePeriod));
      }
      throw streamFailure("CCI open", retCode);
   }
   /**
    * Open a live CCI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#cci} at that bar.
    * <p>The history must hold at least {@code cciLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public CciStream cciOpen( double inHigh[], double inLow[], double inClose[], int optInTimePeriod )
   {
      requireArgument("CCI open", "inHigh", inHigh);
      requireHistory("CCI open", inHigh.length);
      requireArgument("CCI open", "inLow", inLow);
      requireArgument("CCI open", "inClose", inClose);
      requireHistoryLength("CCI open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("CCI open", "inClose", inClose.length, inHigh.length);
      return cciOpenInternal(inHigh, inLow, inClose, 0, optInTimePeriod);
   }
   /**
    * {@link Core#cciOpen} that also fills the output array(s) bit-identically
    * to {@link Core#cci} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link CciStream#outRange()}.
    */
   public CciStream cciOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("CCI openAndFill", "inHigh", inHigh);
      requireHistory("CCI openAndFill", inHigh.length);
      requireArgument("CCI openAndFill", "inLow", inLow);
      requireArgument("CCI openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("CCI openAndFill", inHigh.length, cciLookback(optInTimePeriod));
      requireHistoryLength("CCI openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("CCI openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("CCI openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow || outReal == inClose ) {
         throw streamFailure("CCI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return cciOpenAndFillInternal(inHigh, inLow, inClose, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
