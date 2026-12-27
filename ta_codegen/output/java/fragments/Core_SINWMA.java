/* Sine Weighted Moving Average.
 *
 * List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  TJ       Tejaa11
 *  CX       OpenAI Codex (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  122526 TJ,CX  First version (issue #743).
 *  122626 MF,CC  Symmetric pairs, from the middle out (#743).
 */

/* Using sinwma_ALT2 for TA_ALT={BATCH,JAVA} */

   /**
    * Number of leading input bars {@link Core#sinwma} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the window (default 14; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int sinwmaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#sinwma}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the window (default 14; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int sinwmaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( sinwmaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode sinwmaImpl( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      double sum;
      double norm;
      double midWeight;
      double w0;
      double w1;
      double w2;
      double w3;
      double a0;
      double a1;
      double a2;
      double a3;
      double b0;
      double b1;
      double b2;
      double b3;
      int lookbackTotal;
      int halfPeriod;
      int midOffset;
      int nbBar;
      int outIdx;
      int i;
      int j;
      int w;
      int old0;
      int new0;
      double[] sums = new double[128];
      double[] weights;
      int weights_Idx = 0;
      int maxIdx_weights;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* Half of the symmetric kernel, the weight nearest the middle first. */
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* A window of one bar has no pair. */
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outNBElement.value = endIdx - startIdx + 1;
         i = startIdx;
         for( outIdx = 0; outIdx < outNBElement.value; outIdx += 1 ) {
            outReal[outIdx] = inReal[i++];
         }
         return RetCode.SUCCESS ;
      }
      halfPeriod = optInTimePeriod / 2;
      midOffset = lookbackTotal - lookbackTotal / 2;
      if( halfPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      weights = new double[halfPeriod];
      maxIdx_weights = (halfPeriod)-1;
      weights_Idx = 0;
      norm = 0.0;
      for( j = 0; j < halfPeriod; j += 1 ) {
         weights[j] = Math.sin((double)(halfPeriod - j) * 3.141592653589793 / (double)(optInTimePeriod + 1));
         norm += weights[j];
      }
      norm = norm + norm;
      if( optInTimePeriod % 2 == 1 ) {
         norm += 1.0;
      }
      for( j = 0; j < halfPeriod; j += 1 ) {
         weights[j] = weights[j] / norm;
      }
      midWeight = 0.0;
      if( optInTimePeriod % 2 == 1 ) {
         midWeight = 1.0 / norm;
      }
      /* The first alternate for a compiler that does not vectorize it: each
       * price moves on from pair to pair and is read once per side and pass.
       */
      outIdx = 0;
      i = startIdx;
      while( i <= endIdx ) {
         nbBar = endIdx - i + 1;
         if( nbBar > 128 ) {
            nbBar = 128;
         }
         for( j = 0; j < nbBar; j += 1 ) {
            sums[j] = midWeight * inReal[i - midOffset + j];
         }
         w = 0;
         while( w + 4 <= halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 4 + w;
            w0 = weights[w];
            w1 = weights[w + 1];
            w2 = weights[w + 2];
            w3 = weights[w + 3];
            a1 = inReal[old0 - 1];
            a2 = inReal[old0 - 2];
            a3 = inReal[old0 - 3];
            b0 = inReal[new0 - 3];
            b1 = inReal[new0 - 2];
            b2 = inReal[new0 - 1];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = inReal[old0 + j];
               b3 = inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sum += w1 * (a1 + b1);
               sum += w2 * (a2 + b2);
               sum += w3 * (a3 + b3);
               sums[j] = sum;
               a3 = a2;
               a2 = a1;
               a1 = a0;
               b0 = b1;
               b1 = b2;
               b2 = b3;
            }
            w += 4;
         }
         if( w + 3 == halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 3 + w;
            w0 = weights[w];
            w1 = weights[w + 1];
            w2 = weights[w + 2];
            a1 = inReal[old0 - 1];
            a2 = inReal[old0 - 2];
            b0 = inReal[new0 - 2];
            b1 = inReal[new0 - 1];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = inReal[old0 + j];
               b2 = inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sum += w1 * (a1 + b1);
               sum += w2 * (a2 + b2);
               sums[j] = sum;
               a2 = a1;
               a1 = a0;
               b0 = b1;
               b1 = b2;
            }
         } else if( w + 2 == halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 2 + w;
            w0 = weights[w];
            w1 = weights[w + 1];
            a1 = inReal[old0 - 1];
            b0 = inReal[new0 - 1];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = inReal[old0 + j];
               b1 = inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sum += w1 * (a1 + b1);
               sums[j] = sum;
               a1 = a0;
               b0 = b1;
            }
         } else if( w + 1 == halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 1 + w;
            w0 = weights[w];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = inReal[old0 + j];
               b0 = inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sums[j] = sum;
            }
         }
         /* A window of one price outputs that price, as in the base. Each holds
          * lookbackTotal pairs of equal neighbors, so looking at one pair in
          * every lookbackTotal finds them all.
          */
         for( w = i; w < i + nbBar; w += lookbackTotal ) {
            if( inReal[w] == inReal[w - 1] ) {
               old0 = w - 1;
               while( old0 > w - lookbackTotal && inReal[old0 - 1] == inReal[w] ) {
                  old0 -= 1;
               }
               new0 = w + 1;
               while( new0 < w + lookbackTotal && new0 < i + nbBar && inReal[new0] == inReal[w] ) {
                  new0 += 1;
               }
               for( j = old0 + lookbackTotal; j < new0; j += 1 ) {
                  sums[j - i] = inReal[j];
               }
            }
         }
         for( j = 0; j < nbBar; j += 1 ) {
            outReal[outIdx + j] = sums[j];
         }
         outIdx += nbBar;
         i += nbBar;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode sinwmaImpl( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      double sum;
      double norm;
      double midWeight;
      double w0;
      double w1;
      double w2;
      double w3;
      double a0;
      double a1;
      double a2;
      double a3;
      double b0;
      double b1;
      double b2;
      double b3;
      int lookbackTotal;
      int halfPeriod;
      int midOffset;
      int nbBar;
      int outIdx;
      int i;
      int j;
      int w;
      int old0;
      int new0;
      double[] sums = new double[128];
      double[] weights;
      int weights_Idx = 0;
      int maxIdx_weights;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outNBElement.value = endIdx - startIdx + 1;
         i = startIdx;
         for( outIdx = 0; outIdx < outNBElement.value; outIdx += 1 ) {
            outReal[outIdx] = (double)inReal[i++];
         }
         return RetCode.SUCCESS ;
      }
      halfPeriod = optInTimePeriod / 2;
      midOffset = lookbackTotal - lookbackTotal / 2;
      if( halfPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      weights = new double[halfPeriod];
      maxIdx_weights = (halfPeriod)-1;
      weights_Idx = 0;
      norm = 0.0;
      for( j = 0; j < halfPeriod; j += 1 ) {
         weights[j] = Math.sin((double)(halfPeriod - j) * 3.141592653589793 / (double)(optInTimePeriod + 1));
         norm += weights[j];
      }
      norm = norm + norm;
      if( optInTimePeriod % 2 == 1 ) {
         norm += 1.0;
      }
      for( j = 0; j < halfPeriod; j += 1 ) {
         weights[j] = weights[j] / norm;
      }
      midWeight = 0.0;
      if( optInTimePeriod % 2 == 1 ) {
         midWeight = 1.0 / norm;
      }
      outIdx = 0;
      i = startIdx;
      while( i <= endIdx ) {
         nbBar = endIdx - i + 1;
         if( nbBar > 128 ) {
            nbBar = 128;
         }
         for( j = 0; j < nbBar; j += 1 ) {
            sums[j] = midWeight * (double)inReal[i - midOffset + j];
         }
         w = 0;
         while( w + 4 <= halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 4 + w;
            w0 = weights[w];
            w1 = weights[w + 1];
            w2 = weights[w + 2];
            w3 = weights[w + 3];
            a1 = (double)inReal[old0 - 1];
            a2 = (double)inReal[old0 - 2];
            a3 = (double)inReal[old0 - 3];
            b0 = (double)inReal[new0 - 3];
            b1 = (double)inReal[new0 - 2];
            b2 = (double)inReal[new0 - 1];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = (double)inReal[old0 + j];
               b3 = (double)inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sum += w1 * (a1 + b1);
               sum += w2 * (a2 + b2);
               sum += w3 * (a3 + b3);
               sums[j] = sum;
               a3 = a2;
               a2 = a1;
               a1 = a0;
               b0 = b1;
               b1 = b2;
               b2 = b3;
            }
            w += 4;
         }
         if( w + 3 == halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 3 + w;
            w0 = weights[w];
            w1 = weights[w + 1];
            w2 = weights[w + 2];
            a1 = (double)inReal[old0 - 1];
            a2 = (double)inReal[old0 - 2];
            b0 = (double)inReal[new0 - 2];
            b1 = (double)inReal[new0 - 1];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = (double)inReal[old0 + j];
               b2 = (double)inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sum += w1 * (a1 + b1);
               sum += w2 * (a2 + b2);
               sums[j] = sum;
               a2 = a1;
               a1 = a0;
               b0 = b1;
               b1 = b2;
            }
         } else if( w + 2 == halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 2 + w;
            w0 = weights[w];
            w1 = weights[w + 1];
            a1 = (double)inReal[old0 - 1];
            b0 = (double)inReal[new0 - 1];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = (double)inReal[old0 + j];
               b1 = (double)inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sum += w1 * (a1 + b1);
               sums[j] = sum;
               a1 = a0;
               b0 = b1;
            }
         } else if( w + 1 == halfPeriod ) {
            old0 = i - lookbackTotal + halfPeriod - 1 - w;
            new0 = i - halfPeriod + 1 + w;
            w0 = weights[w];
            for( j = 0; j < nbBar; j += 1 ) {
               a0 = (double)inReal[old0 + j];
               b0 = (double)inReal[new0 + j];
               sum = sums[j];
               sum += w0 * (a0 + b0);
               sums[j] = sum;
            }
         }
         for( w = i; w < i + nbBar; w += lookbackTotal ) {
            if( (double)inReal[w] == (double)inReal[w - 1] ) {
               old0 = w - 1;
               while( old0 > w - lookbackTotal && (double)inReal[old0 - 1] == (double)inReal[w] ) {
                  old0 -= 1;
               }
               new0 = w + 1;
               while( new0 < w + lookbackTotal && new0 < i + nbBar && (double)inReal[new0] == (double)inReal[w] ) {
                  new0 += 1;
               }
               for( j = old0 + lookbackTotal; j < new0; j += 1 ) {
                  sums[j - i] = (double)inReal[j];
               }
            }
         }
         for( j = 0; j < nbBar; j += 1 ) {
            outReal[outIdx + j] = sums[j];
         }
         outIdx += nbBar;
         i += nbBar;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Sine Weighted Moving Average gives the middle of the last N bars more
    * weight than either end. The weights follow half a sine wave. Both
    * endpoints have positive weight, and the centre of the window lags the
    * newest bar by (N-1)/2 bars.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/sinwma">ta-lib.org/functions/sinwma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>At period 1 the output copies the input. At period 2 it agrees with the two-bar simple moving average up to rounding.</li>
    * <li>When every price in the window is the same, the output is that price exactly.</li>
    * <li>Some charting tools call this average SWMA. In TA-Lib, SWMA uses the fixed four-bar weights 1, 2, 2, 1.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#sinwmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Data on which to compute the average.
    * @param optInTimePeriod Number of bars in the window (default 14; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Sine Weighted Moving Average line. Must hold at least
    *        {@code endIdx - max(startIdx, sinwmaLookback(...)) + 1} values, and never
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
    * @see Core#swma
    * @see Core#sma
    * @see Core#trima
    * @see Core#alma
    */
   public OutRange sinwma( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("SINWMA", startIdx, endIdx);
      int guardStart = clampedStart("SINWMA", startIdx, sinwmaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("SINWMA", "inReal", inReal, guardInLen);
      requireLength("SINWMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = sinwmaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("SINWMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Sine Weighted Moving Average gives the middle of the last N bars more
    * weight than either end. The weights follow half a sine wave. Both
    * endpoints have positive weight, and the centre of the window lags the
    * newest bar by (N-1)/2 bars.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/sinwma">ta-lib.org/functions/sinwma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>At period 1 the output copies the input. At period 2 it agrees with the two-bar simple moving average up to rounding.</li>
    * <li>When every price in the window is the same, the output is that price exactly.</li>
    * <li>Some charting tools call this average SWMA. In TA-Lib, SWMA uses the fixed four-bar weights 1, 2, 2, 1.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#sinwmaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Data on which to compute the average.
    * @param optInTimePeriod Number of bars in the window (default 14; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Sine Weighted Moving Average line. Must hold at least
    *        {@code endIdx - max(startIdx, sinwmaLookback(...)) + 1} values, and never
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
    * @see Core#swma
    * @see Core#sma
    * @see Core#trima
    * @see Core#alma
    */
   public OutRange sinwma( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double outReal[] )
   {
      requireIndexRange("SINWMA", startIdx, endIdx);
      int guardStart = clampedStart("SINWMA", startIdx, sinwmaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("SINWMA", "inReal", inReal, guardInLen);
      requireLength("SINWMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = sinwmaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("SINWMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live SINWMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#sinwma} over the same series.
    * Open with {@link Core#sinwmaOpen}; there is no close — the handle is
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
   public static final class SinwmaStream {
      private double midWeight;
      private double cur_outReal;
      private int lookbackTotal;
      private int halfPeriod;
      private int midOffset;
      private int oldest;
      private double[] cb_weights;
      private double[] cb_window;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private int outRangeBegIdx;

      private SinwmaStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#sinwma} reports over the same bars: the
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
      public OutRange outRange() { return new OutRange(outRangeBegIdx, INDEX_MAX + 1 - outRangeBegIdx - (left & 0x7FFFFFFF)); }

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
         if( (this.left & 0x7FFFFFFF) == 0 )
            throw failure("SINWMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private SinwmaStream( SinwmaStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.midWeight = other.midWeight;
         this.lookbackTotal = other.lookbackTotal;
         this.halfPeriod = other.halfPeriod;
         this.midOffset = other.midOffset;
         this.oldest = other.oldest;
         this.cb_weights = other.cb_weights.clone();
         this.cb_window = other.cb_window.clone();
         this.cur_outReal = other.cur_outReal;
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
      public double update( double inReal ) {
         int left = this.left;
         if( left <= 0 ) {
            if( (left & 0x7FFFFFFF) == 0 )
               throw failure("SINWMA update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("SINWMA update", "inReal");
            Core.sinwmaRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("SINWMA update", "inReal");
         Core.sinwmaStepImpl(this, inReal);
         this.left = left - 1;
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
      public double peek( double inReal ) {
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("SINWMA peek", "inReal");
         SinwmaStream sp = this;
         double sum;
         double newest;
         int j;
         double cur_outReal;
         int oldest = sp.oldest;
         if( sp.left < 0 ) {
            cur_outReal = inReal;
            return cur_outReal ;
         }
         newest = inReal;
         sum = sp.midWeight * sp.cb_window[oldest + sp.midOffset];
         for( j = 0; j < sp.halfPeriod - 1; j += 1 ) {
            sum += sp.cb_weights[j] * (sp.cb_window[oldest + sp.halfPeriod - 1 - j] + sp.cb_window[oldest + sp.midOffset + 1 + j]);
         }
         sum += sp.cb_weights[sp.halfPeriod - 1] * (sp.cb_window[oldest] + newest);
         if( sp.cb_window[oldest] == newest ) {
            j = 1;
            while( j < sp.lookbackTotal && sp.cb_window[oldest + j] == newest ) {
               j += 1;
            }
            if( j == sp.lookbackTotal ) {
               sum = newest;
            }
         }
         oldest += 1;
         cur_outReal = sum;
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
      public SinwmaStream clone() {
         return new SinwmaStream(this);
      }
   }
   private static void sinwmaStepImpl( SinwmaStream sp, double inReal )
   {
      double sum;
      double newest;
      int j;
      newest = inReal;
      sum = sp.midWeight * sp.cb_window[sp.oldest + sp.midOffset];
      for( j = 0; j < sp.halfPeriod - 1; j += 1 ) {
         sum += sp.cb_weights[j] * (sp.cb_window[sp.oldest + sp.halfPeriod - 1 - j] + sp.cb_window[sp.oldest + sp.midOffset + 1 + j]);
      }
      sum += sp.cb_weights[sp.halfPeriod - 1] * (sp.cb_window[sp.oldest] + newest);
      if( sp.cb_window[sp.oldest] == newest ) {
         j = 1;
         while( j < sp.lookbackTotal && sp.cb_window[sp.oldest + j] == newest ) {
            j += 1;
         }
         if( j == sp.lookbackTotal ) {
            sum = newest;
         }
      }
      sp.cb_window[sp.oldest] = newest;
      sp.cb_window[sp.oldest + sp.lookbackTotal] = newest;
      sp.oldest += 1;
      if( sp.oldest >= sp.lookbackTotal ) {
         sp.oldest = 0;
      }
      sp.cur_outReal = sum;
   }
   private static void sinwmaRareStepImpl( SinwmaStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode sinwmaOpenImpl( SinwmaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double sum = 0;
      double norm;
      double midWeight;
      double newest = 0;
      int lookbackTotal;
      int halfPeriod;
      int midOffset;
      int outIdx;
      int i;
      int j;
      int oldest;
      double[] weights;
      int weights_Idx = 0;
      int maxIdx_weights = 0;
      double[] window;
      int window_Idx = 0;
      int maxIdx_window = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 ) {
         int fillLb = sinwmaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.midWeight = 0.0;
         sp.lookbackTotal = 0;
         sp.halfPeriod = 0;
         sp.midOffset = 0;
         sp.oldest = 0;
         sp.cb_weights = new double[1];
         sp.cb_window = new double[1];
         outBegIdx.value = fillLb;
         outNBElement.value = historyLen - fillLb;
         if( outStride == 0 ) {
            outReal[0] = inReal[historyLen - 1];
         } else {
            for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {
               outReal[fillIdx] = inReal[fillLb + fillIdx];
            }
         }
         sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
         return RetCode.SUCCESS;
      }
      /* Half of the symmetric kernel, the weight nearest the middle first. */
      /* The bars before the current one, each stored twice, lookbackTotal apart:
       * from `oldest` on they are contiguous, oldest first.
       */
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      halfPeriod = optInTimePeriod / 2;
      if( halfPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      weights = new double[halfPeriod];
      maxIdx_weights = (halfPeriod)-1;
      weights_Idx = 0;
      if( 2 * lookbackTotal < 1 ) return RetCode.INTERNAL_ERROR;
      window = new double[2 * lookbackTotal];
      maxIdx_window = (2 * lookbackTotal)-1;
      window_Idx = 0;
      norm = 0.0;
      for( j = 0; j < halfPeriod; j += 1 ) {
         weights[j] = Math.sin((double)(halfPeriod - j) * 3.141592653589793 / (double)(optInTimePeriod + 1));
         norm += weights[j];
      }
      norm = norm + norm;
      if( optInTimePeriod % 2 == 1 ) {
         norm += 1.0;
      }
      for( j = 0; j < halfPeriod; j += 1 ) {
         weights[j] = weights[j] / norm;
      }
      midWeight = 0.0;
      if( optInTimePeriod % 2 == 1 ) {
         midWeight = 1.0 / norm;
      }
      /* The pairs go from the middle out: a stream then reads the bar it stored
       * last at the end of the sum, where the wait for that store costs nothing.
       * A window of one price outputs that price, which the rounded sum can miss
       * by a last digit; only a window that starts and ends on one price is
       * checked for it.
       */
      midOffset = lookbackTotal / 2;
      for( j = 0; j < lookbackTotal; j += 1 ) {
         window[j] = inReal[startIdx - lookbackTotal + j];
         window[j + lookbackTotal] = inReal[startIdx - lookbackTotal + j];
      }
      oldest = 0;
      outIdx = 0;
      i = startIdx;
      while( i <= endIdx ) {
         newest = inReal[i];
         sum = midWeight * window[oldest + midOffset];
         for( j = 0; j < halfPeriod - 1; j += 1 ) {
            sum += weights[j] * (window[oldest + halfPeriod - 1 - j] + window[oldest + midOffset + 1 + j]);
         }
         sum += weights[halfPeriod - 1] * (window[oldest] + newest);
         if( window[oldest] == newest ) {
            j = 1;
            while( j < lookbackTotal && window[oldest + j] == newest ) {
               j += 1;
            }
            if( j == lookbackTotal ) {
               sum = newest;
            }
         }
         window[oldest] = newest;
         window[oldest + lookbackTotal] = newest;
         oldest += 1;
         if( oldest >= lookbackTotal ) {
            oldest = 0;
         }
         outReal[outIdx * outStride] = sum;
         outIdx += 1;
         i += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capCb_weights = maxIdx_weights + 1;
      if( capCb_weights > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_window = maxIdx_window + 1;
      if( capCb_window / 2 > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.midWeight = midWeight;
      sp.lookbackTotal = lookbackTotal;
      sp.halfPeriod = halfPeriod;
      sp.midOffset = midOffset;
      sp.oldest = oldest;
      sp.cb_weights = weights;
      sp.cb_window = window;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* sinwmaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   SinwmaStream sinwmaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      SinwmaStream sp = new SinwmaStream();
      RetCode retCode = sinwmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("SINWMA openAndFill", inReal.length, startIdx, sinwmaLookback(optInTimePeriod));
      }
      throw streamFailure("SINWMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind sinwmaOpen (composition seam). */
   SinwmaStream sinwmaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      SinwmaStream sp = new SinwmaStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = sinwmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("SINWMA open", inReal.length, startIdx, sinwmaLookback(optInTimePeriod));
      }
      throw streamFailure("SINWMA open", retCode);
   }
   /**
    * Open a live SINWMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#sinwma} at that bar.
    * <p>The history must hold at least {@code sinwmaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public SinwmaStream sinwmaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("SINWMA open", "inReal", inReal);
      requireHistory("SINWMA open", inReal.length);
      return sinwmaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#sinwmaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#sinwma} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link SinwmaStream#outRange()}.
    */
   public SinwmaStream sinwmaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("SINWMA openAndFill", "inReal", inReal);
      requireHistory("SINWMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("SINWMA openAndFill", inReal.length, sinwmaLookback(optInTimePeriod));
      requireLength("SINWMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("SINWMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return sinwmaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
