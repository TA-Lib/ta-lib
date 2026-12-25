/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  083126 MF,CC  First version (issue #273).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122426 MF,CC  Fix #762. A price that has not moved is on all three bands.
 */

   /**
    * Number of leading input bars {@link Core#kc} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Smoothing period of the typical price moving
    *        average (default 20; range 2..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param optInATRPeriod Smoothing period of the Average True Range (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDev Multiplier applied to the Average True Range (default 2;
    *        {@link Core#REAL_DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int kcLookback( int optInTimePeriod, int optInATRPeriod, double optInNbDev )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      if( optInATRPeriod == Integer.MIN_VALUE ) {
         optInATRPeriod = 10;
      } else if( optInATRPeriod < 1 || optInATRPeriod > 100000 ) {
         return -1;
      }
      if( optInNbDev == REAL_DEFAULT ) {
         optInNbDev = 2e0;
      } else if( !(optInNbDev >= REAL_MIN && optInNbDev <= REAL_MAX) ) {
         return -1;
      }
      int emaLookback;
      int atrLookback;
      /* A band value needs BOTH the centre line and the ATR at the same bar, so the
       * first valid output is the later of the two lookbacks. Each term is exactly
       * the lookback of the function it comes from and is never restated here, which
       * is what makes KC inherit TA_FUNC_UNST_EMA and TA_FUNC_UNST_ATR from its two
       * callees. Reporting the honest max keeps outBegIdx == lookback (issue #99),
       * which streaming's Open depends on.
       */
      emaLookback = emaLookback(optInTimePeriod);
      atrLookback = atrLookback(optInATRPeriod);
      return (emaLookback > atrLookback) ? emaLookback : atrLookback ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#kc}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Smoothing period of the typical price moving
    *        average (default 20; range 2..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param optInATRPeriod Smoothing period of the Average True Range (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDev Multiplier applied to the Average True Range (default 2;
    *        {@link Core#REAL_DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int kcDisplayShift( int optInTimePeriod, int optInATRPeriod, double optInNbDev, int outputIdx )
   {
      if( kcLookback( optInTimePeriod, optInATRPeriod, optInNbDev ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode kcImpl( int startIdx,
                   int endIdx,
                   double inHigh[],
                   double inLow[],
                   double inClose[],
                   int optInTimePeriod,
                   int optInATRPeriod,
                   double optInNbDev,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outRealUpperBand[],
                   double outRealMiddleBand[],
                   double outRealLowerBand[] )
   {
      RetCode retCode;
      int i;
      int j;
      int nbElement;
      int rangeStep;
      int lookbackTotal;
      int emaLookback;
      int tpStartIdx;
      MInteger tempBegIdx = new MInteger();
      MInteger tempNbElement = new MInteger();
      MInteger atrBegIdx = new MInteger();
      double tempReal;
      double middle;
      double nbDev;
      double[] tempTP;
      double[] tempMid;
      double[] tempATR;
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
      if( optInATRPeriod == Integer.MIN_VALUE ) {
         optInATRPeriod = 10;
      } else if( optInATRPeriod < 1 || optInATRPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDev == REAL_DEFAULT ) {
         optInNbDev = 2e0;
      } else if( !(optInNbDev >= REAL_MIN && optInNbDev <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      emaLookback = emaLookback(optInTimePeriod);
      lookbackTotal = kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev);
      /* Nothing to produce: the range ends before the lookback. Return before
       * touching anything, so that a caller-supplied input which stops short of
       * endIdx is never read past its end.
       */
      if( lookbackTotal > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Each leg is the shipped function over this range, so nothing here
       * over-warms the shorter one: a caller who
       * wants the band converged sets TA_FUNC_UNST_ATR, exactly as they would when
       * calling TA_ATR directly. The typical price is a derived input, so it is
       * materialized only over the window the moving average reads.
       */
      /* The first-bar seed: the typical price starts on bar 0 so the moving
       * average seeds there, and is entered at startIdx itself.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         tpStartIdx = 0;
         emaLookback = startIdx;
      } else {
         tpStartIdx = startIdx - emaLookback;
      }
      tempTP = new double[(int)((endIdx - tpStartIdx + 1) * 1)];
      tempATR = new double[(int)((endIdx - startIdx + 1) * 1)];
      OutRange _xr0 = typprice(tpStartIdx, endIdx, inHigh, inLow, inClose, tempTP);
      tempBegIdx.value = _xr0.begIdx();
      tempNbElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      OutRange _xr1 = atr(startIdx, endIdx, inHigh, inLow, inClose, optInATRPeriod, tempATR);
      atrBegIdx.value = _xr1.begIdx();
      tempNbElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      /* The search below reads the close, so the average does not go into the output
       * that is it.
       */
      if( inClose == outRealMiddleBand ) {
         tempMid = tempTP;
      } else {
         tempMid = outRealMiddleBand;
      }
      /* tempTP is bar-tpStartIdx relative, where startIdx is emaLookback under
       * either seed: the moving average's first output lands where the ATR's is.
       */
      OutRange _xr2 = ema(emaLookback, endIdx - tpStartIdx, tempTP, optInTimePeriod, tempMid);
      outBegIdx.value = _xr2.begIdx();
      outNBElement.value = _xr2.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outNBElement.value = 0;
         return retCode ;
      }
      outBegIdx.value = startIdx;
      /* Bands of no width, no range left and the average within rounding of the
       * close: the price has not moved, and the bands are on it (#762). An average
       * still catching up is not within rounding, and stays. The range fades by at
       * most half a bar from a period of 2 up, so one bar in 16 tells whether the
       * next 15 can be there.
       */
      rangeStep = (optInATRPeriod > 1) ? 16 : 1;
      i = 0;
      while( i < outNBElement.value ) {
         if( tempATR[i] <= 0.000000001 * Math.abs(tempMid[i]) ) {
            for( j = i; j < outNBElement.value && (j < i + rangeStep || tempATR[j] <= 0.00000000000001 * Math.abs(tempMid[j])); j += 1 ) {
               if( tempATR[j] <= 0.00000000000001 * Math.abs(tempMid[j]) ) {
                  middle = tempMid[j];
                  tempReal = tempATR[j] * optInNbDev;
                  if( middle + tempReal == middle - tempReal && Math.abs(middle - inClose[atrBegIdx.value + j]) <= 0.000000000004 * Math.abs(inClose[atrBegIdx.value + j]) ) {
                     tempMid[j] = inClose[atrBegIdx.value + j];
                     tempATR[j] = 0.0;
                  }
               }
            }
            i = j;
         } else {
            i += rangeStep;
         }
      }
      if( tempMid != outRealMiddleBand ) {
         System.arraycopy(tempMid, 0, outRealMiddleBand, 0, outNBElement.value * 1);
      }
      /* Read once: RyuJIT otherwise reloads both from the stack on every bar. */
      nbElement = outNBElement.value;
      nbDev = optInNbDev;
      for( i = 0; i < nbElement; i += 1 ) {
         middle = outRealMiddleBand[i];
         tempReal = tempATR[i] * nbDev;
         outRealUpperBand[i] = middle + tempReal;
         outRealLowerBand[i] = middle - tempReal;
      }
      return RetCode.SUCCESS ;
   }
   RetCode kcImpl( int startIdx,
                   int endIdx,
                   float inHigh[],
                   float inLow[],
                   float inClose[],
                   int optInTimePeriod,
                   int optInATRPeriod,
                   double optInNbDev,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outRealUpperBand[],
                   double outRealMiddleBand[],
                   double outRealLowerBand[] )
   {
      RetCode retCode;
      int i;
      int j;
      int nbElement;
      int rangeStep;
      int lookbackTotal;
      int emaLookback;
      int tpStartIdx;
      MInteger tempBegIdx = new MInteger();
      MInteger tempNbElement = new MInteger();
      MInteger atrBegIdx = new MInteger();
      double tempReal;
      double middle;
      double nbDev;
      double[] tempTP;
      double[] tempMid;
      double[] tempATR;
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
      if( optInATRPeriod == Integer.MIN_VALUE ) {
         optInATRPeriod = 10;
      } else if( optInATRPeriod < 1 || optInATRPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDev == REAL_DEFAULT ) {
         optInNbDev = 2e0;
      } else if( !(optInNbDev >= REAL_MIN && optInNbDev <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      emaLookback = emaLookback(optInTimePeriod);
      lookbackTotal = kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev);
      if( lookbackTotal > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         tpStartIdx = 0;
         emaLookback = startIdx;
      } else {
         tpStartIdx = startIdx - emaLookback;
      }
      tempTP = new double[(int)((endIdx - tpStartIdx + 1) * 1)];
      tempATR = new double[(int)((endIdx - startIdx + 1) * 1)];
      OutRange _xr0 = typprice(tpStartIdx, endIdx, inHigh, inLow, inClose, tempTP);
      tempBegIdx.value = _xr0.begIdx();
      tempNbElement.value = _xr0.count();
      retCode = RetCode.SUCCESS;
      OutRange _xr1 = atr(startIdx, endIdx, inHigh, inLow, inClose, optInATRPeriod, tempATR);
      atrBegIdx.value = _xr1.begIdx();
      tempNbElement.value = _xr1.count();
      retCode = RetCode.SUCCESS;
      if( false ) {
         tempMid = tempTP;
      } else {
         tempMid = outRealMiddleBand;
      }
      OutRange _xr2 = ema(emaLookback, endIdx - tpStartIdx, tempTP, optInTimePeriod, tempMid);
      outBegIdx.value = _xr2.begIdx();
      outNBElement.value = _xr2.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outNBElement.value = 0;
         return retCode ;
      }
      outBegIdx.value = startIdx;
      rangeStep = (optInATRPeriod > 1) ? 16 : 1;
      i = 0;
      while( i < outNBElement.value ) {
         if( tempATR[i] <= 0.000000001 * Math.abs(tempMid[i]) ) {
            for( j = i; j < outNBElement.value && (j < i + rangeStep || tempATR[j] <= 0.00000000000001 * Math.abs(tempMid[j])); j += 1 ) {
               if( tempATR[j] <= 0.00000000000001 * Math.abs(tempMid[j]) ) {
                  middle = tempMid[j];
                  tempReal = tempATR[j] * optInNbDev;
                  if( middle + tempReal == middle - tempReal && Math.abs(middle - (double)inClose[atrBegIdx.value + j]) <= 0.000000000004 * Math.abs((double)inClose[atrBegIdx.value + j]) ) {
                     tempMid[j] = (double)inClose[atrBegIdx.value + j];
                     tempATR[j] = 0.0;
                  }
               }
            }
            i = j;
         } else {
            i += rangeStep;
         }
      }
      if( tempMid != outRealMiddleBand ) {
         System.arraycopy(tempMid, 0, outRealMiddleBand, 0, outNBElement.value * 1);
      }
      nbElement = outNBElement.value;
      nbDev = optInNbDev;
      for( i = 0; i < nbElement; i += 1 ) {
         middle = outRealMiddleBand[i];
         tempReal = tempATR[i] * nbDev;
         outRealUpperBand[i] = middle + tempReal;
         outRealLowerBand[i] = middle - tempReal;
      }
      return RetCode.SUCCESS ;
   }
   /**
    * Keltner Channels: three overlap lines around price. The centre line is an
    * exponential moving average of the typical price; the outer bands sit a
    * multiple of the Average True Range above and below it. The band width
    * tracks volatility, so the channel widens in fast markets and narrows in
    * quiet ones.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/kc">ta-lib.org/functions/kc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Several incompatible indicators are published under the name "Keltner Channel", disagreeing by percent rather than by rounding. This is the typical-price centre line with a Wilder-smoothed Average True Range band, the form implemented by TTR and ta4j.</li>
    * <li>Chester Keltner's 1960 original smooths the typical price with a simple moving average and takes the band from the plain daily range; the widely charted modern variant centres on the close instead. Expect a visible difference against a package plotting either.</li>
    * <li>TTR ties the Average True Range period to the centre line's period. Here the two are independent, so the band width can be tuned separately.</li>
    * <li>The centre line and the band are separate recursions, each with its own warm-up. They are entered at their own lookbacks, so a caller who wants either one converged sets that function's unstable period — {@code TA_FUNC_UNST_EMA} for the centre line, {@code TA_FUNC_UNST_ATR} for the band.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#kcLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Smoothing period of the typical price moving
    *        average (default 20; range 2..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param optInATRPeriod Smoothing period of the Average True Range (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDev Multiplier applied to the Average True Range (default 2;
    *        {@link Core#REAL_DEFAULT} selects the default).
    * @param outRealUpperBand Centre line plus the scaled Average True Range.
    *        Must hold at least {@code endIdx - max(startIdx, kcLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outRealMiddleBand Exponential moving average of the typical price.
    *        Must hold at least {@code endIdx - max(startIdx, kcLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outRealLowerBand Centre line minus the scaled Average True Range.
    *        Must hold at least {@code endIdx - max(startIdx, kcLookback(...)) + 1}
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
    * @see Core#ema
    * @see Core#atr
    * @see Core#typprice
    * @see Core#bbands
    * @see Core#accbands
    */
   public OutRange kc( int startIdx,
                       int endIdx,
                       double inHigh[],
                       double inLow[],
                       double inClose[],
                       int optInTimePeriod,
                       int optInATRPeriod,
                       double optInNbDev,
                       double outRealUpperBand[],
                       double outRealMiddleBand[],
                       double outRealLowerBand[] )
   {
      requireIndexRange("KC", startIdx, endIdx);
      int guardStart = clampedStart("KC", startIdx, kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("KC", "inHigh", inHigh, guardInLen);
      requireLength("KC", "inLow", inLow, guardInLen);
      requireLength("KC", "inClose", inClose, guardInLen);
      requireLength("KC", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("KC", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("KC", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = kcImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("KC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Keltner Channels: three overlap lines around price. The centre line is an
    * exponential moving average of the typical price; the outer bands sit a
    * multiple of the Average True Range above and below it. The band width
    * tracks volatility, so the channel widens in fast markets and narrows in
    * quiet ones.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/kc">ta-lib.org/functions/kc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Several incompatible indicators are published under the name "Keltner Channel", disagreeing by percent rather than by rounding. This is the typical-price centre line with a Wilder-smoothed Average True Range band, the form implemented by TTR and ta4j.</li>
    * <li>Chester Keltner's 1960 original smooths the typical price with a simple moving average and takes the band from the plain daily range; the widely charted modern variant centres on the close instead. Expect a visible difference against a package plotting either.</li>
    * <li>TTR ties the Average True Range period to the centre line's period. Here the two are independent, so the band width can be tuned separately.</li>
    * <li>The centre line and the band are separate recursions, each with its own warm-up. They are entered at their own lookbacks, so a caller who wants either one converged sets that function's unstable period — {@code TA_FUNC_UNST_EMA} for the centre line, {@code TA_FUNC_UNST_ATR} for the band.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#kcLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod Smoothing period of the typical price moving
    *        average (default 20; range 2..100000; {@code Integer.MIN_VALUE} selects
    *        the default).
    * @param optInATRPeriod Smoothing period of the Average True Range (default
    *        10; range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDev Multiplier applied to the Average True Range (default 2;
    *        {@link Core#REAL_DEFAULT} selects the default).
    * @param outRealUpperBand Centre line plus the scaled Average True Range.
    *        Must hold at least {@code endIdx - max(startIdx, kcLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outRealMiddleBand Exponential moving average of the typical price.
    *        Must hold at least {@code endIdx - max(startIdx, kcLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outRealLowerBand Centre line minus the scaled Average True Range.
    *        Must hold at least {@code endIdx - max(startIdx, kcLookback(...)) + 1}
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
    * @see Core#ema
    * @see Core#atr
    * @see Core#typprice
    * @see Core#bbands
    * @see Core#accbands
    */
   public OutRange kc( int startIdx,
                       int endIdx,
                       float inHigh[],
                       float inLow[],
                       float inClose[],
                       int optInTimePeriod,
                       int optInATRPeriod,
                       double optInNbDev,
                       double outRealUpperBand[],
                       double outRealMiddleBand[],
                       double outRealLowerBand[] )
   {
      requireIndexRange("KC", startIdx, endIdx);
      int guardStart = clampedStart("KC", startIdx, kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("KC", "inHigh", inHigh, guardInLen);
      requireLength("KC", "inLow", inLow, guardInLen);
      requireLength("KC", "inClose", inClose, guardInLen);
      requireLength("KC", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("KC", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("KC", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = kcImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("KC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using kc_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live KC stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#kc} over the same series.
    * Open with {@link Core#kcOpen}; there is no close — the handle is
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
   public static final class KcStream {
      private Core core;
      private int optInTimePeriod;
      private int optInATRPeriod;
      private double optInNbDev;
      private double cur_outRealUpperBand;
      private double cur_outRealMiddleBand;
      private double cur_outRealLowerBand;
      private TyppriceStream sub0;
      private AtrStream sub1;
      private EmaStream sub2;
      private int outRangeBegIdx;
      private int outRangeCount;

      private KcStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#kc} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(KcOut)} keeps answering the previous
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
            throw failure("KC advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private KcStream( KcStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInATRPeriod = other.optInATRPeriod;
         this.optInNbDev = other.optInNbDev;
         this.cur_outRealUpperBand = other.cur_outRealUpperBand;
         this.cur_outRealMiddleBand = other.cur_outRealMiddleBand;
         this.cur_outRealLowerBand = other.cur_outRealLowerBand;
         this.sub0 = new TyppriceStream(other.sub0);
         this.sub1 = new AtrStream(other.sub1);
         this.sub2 = new EmaStream(other.sub2);
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(KcOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inHigh, double inLow, double inClose, KcOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("KC update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("KC update", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("KC update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         core.kcStepImpl(this, inHigh, inLow, inClose);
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
      public void peek( double inHigh, double inLow, double inClose, KcOut out ) {
         requireArgument("KC peek", "out", out);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("KC peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         KcStream sp = this;
         double middle = 0.0;
         double tempReal = 0.0;
         double cur_tempTP = 0.0;
         double cur_tempATR = 0.0;
         double cur_outRealMiddleBand = 0.0;
         double cur_outRealUpperBand = 0.0;
         double cur_outRealLowerBand = 0.0;
         /* Pipeline the new bar through the sub-streams (batch tail order). */
         cur_tempTP = sp.sub0.peek(inHigh, inLow, inClose);
         cur_tempATR = sp.sub1.peek(inHigh, inLow, inClose);
         cur_outRealMiddleBand = sp.sub2.peek(cur_tempTP);
         /* Combine map (batch tail, per bar). */
         middle = cur_outRealMiddleBand;
         tempReal = cur_tempATR * sp.optInNbDev;
         cur_outRealUpperBand = middle + tempReal;
         cur_outRealLowerBand = middle - tempReal;
         /* Combine map (batch tail, per bar). */
         if( cur_outRealUpperBand == cur_outRealLowerBand && cur_tempATR <= 0.00000000000001 * Math.abs(cur_outRealMiddleBand) && Math.abs(cur_outRealMiddleBand - inClose) <= 0.000000000004 * Math.abs(inClose) ) {
            cur_outRealUpperBand = inClose;
            cur_outRealMiddleBand = inClose;
            cur_outRealLowerBand = inClose;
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
      public void value( KcOut out ) {
         requireArgument("KC value", "out", out);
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
      public KcStream clone() {
         return new KcStream(this);
      }
   }

   /**
    * The outputs of one KC bar, written by the stream into an object the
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
   public static final class KcOut {
      /** Centre line plus the scaled Average True Range. */
      public double realUpperBand;
      /** Exponential moving average of the typical price. */
      public double realMiddleBand;
      /** Centre line minus the scaled Average True Range. */
      public double realLowerBand;
   }
   private void kcStepImpl( KcStream sp, double inHigh, double inLow, double inClose )
   {
      double middle = 0.0;
      double tempReal = 0.0;
      double cur_tempTP = 0.0;
      double cur_tempATR = 0.0;
      double cur_outRealMiddleBand = 0.0;
      double cur_outRealUpperBand = 0.0;
      double cur_outRealLowerBand = 0.0;
      /* Pipeline the new bar through the sub-streams (batch tail order). */
      cur_tempTP = sp.sub0.update(inHigh, inLow, inClose);
      cur_tempATR = sp.sub1.update(inHigh, inLow, inClose);
      cur_outRealMiddleBand = sp.sub2.update(cur_tempTP);
      /* Combine map (batch tail, per bar). */
      middle = cur_outRealMiddleBand;
      tempReal = cur_tempATR * sp.optInNbDev;
      cur_outRealUpperBand = middle + tempReal;
      cur_outRealLowerBand = middle - tempReal;
      /* Combine map (batch tail, per bar). */
      if( cur_outRealUpperBand == cur_outRealLowerBand && cur_tempATR <= 0.00000000000001 * Math.abs(cur_outRealMiddleBand) && Math.abs(cur_outRealMiddleBand - inClose) <= 0.000000000004 * Math.abs(inClose) ) {
         cur_outRealUpperBand = inClose;
         cur_outRealMiddleBand = inClose;
         cur_outRealLowerBand = inClose;
      }
      sp.cur_outRealUpperBand = cur_outRealUpperBand;
      sp.cur_outRealMiddleBand = cur_outRealMiddleBand;
      sp.cur_outRealLowerBand = cur_outRealLowerBand;
   }
   private RetCode kcOpenImpl( KcStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, int optInATRPeriod, double optInNbDev, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[], int outStride )
   {
      RetCode retCode;
      int i;
      int lookbackTotal;
      int emaLookback;
      int tpStartIdx;
      MInteger tempBegIdx = new MInteger();
      MInteger tempNbElement = new MInteger();
      MInteger atrBegIdx = new MInteger();
      double tempReal = 0;
      double middle = 0;
      double[] tempTP;
      double[] tempATR;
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
      if( optInATRPeriod == Integer.MIN_VALUE ) {
         optInATRPeriod = 10;
      } else if( optInATRPeriod < 1 || optInATRPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDev == REAL_DEFAULT ) {
         optInNbDev = 2e0;
      } else if( !(optInNbDev >= REAL_MIN && optInNbDev <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( historyLen < kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      double[] sc_outRealUpperBand = outStride == 1 ? outRealUpperBand : new double[historyLen];
      double[] sc_outRealMiddleBand = outStride == 1 ? outRealMiddleBand : new double[historyLen];
      double[] sc_outRealLowerBand = outStride == 1 ? outRealLowerBand : new double[historyLen];
      int lagNb0 = 0;
      int lagNb1 = 0;
      int lagNb2 = 0;
      emaLookback = emaLookback(optInTimePeriod);
      lookbackTotal = kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev);
      /* Nothing to produce: the range ends before the lookback. Return before
       * touching anything, so that a caller-supplied input which stops short of
       * endIdx is never read past its end.
       */
      if( lookbackTotal > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Each leg is the shipped function over this range, so nothing here
       * over-warms the shorter one: a caller who
       * wants the band converged sets TA_FUNC_UNST_ATR, exactly as they would when
       * calling TA_ATR directly. The typical price is a derived input, so it is
       * materialized only over the window the moving average reads.
       */
      /* The first-bar seed: the typical price starts on bar 0 so the moving
       * average seeds there, and is entered at startIdx itself.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         tpStartIdx = 0;
         emaLookback = startIdx;
      } else {
         tpStartIdx = startIdx - emaLookback;
      }
      tempTP = new double[(int)((endIdx - tpStartIdx + 1) * 1)];
      tempATR = new double[(int)((endIdx - startIdx + 1) * 1)];
      lagNb0 = endIdx + 1;
      /* Sub-stream 0: typprice over `inHigh, inLow, inClose`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      TyppriceStream sub0 = typpriceOpenAndFillInternal(inHigh, inLow, inClose, tpStartIdx, tempBegIdx, tempNbElement, tempTP);
      retCode = RetCode.SUCCESS;
      lagNb1 = tempNbElement.value;
      /* Sub-stream 1: atr over `inHigh, inLow, inClose`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      AtrStream sub1 = atrOpenAndFillInternal(inHigh, inLow, inClose, startIdx, optInATRPeriod, atrBegIdx, tempNbElement, tempATR);
      retCode = RetCode.SUCCESS;
      lagNb2 = tempNbElement.value;
      /* tempTP is bar-tpStartIdx relative, where startIdx is emaLookback under
       * either seed: the moving average's first output lands where the ATR's is.
       */
      /* Sub-stream 2: ema over `tempTP`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      EmaStream sub2 = emaOpenAndFillInternal(java.util.Arrays.copyOfRange(tempTP, 0, (endIdx - tpStartIdx) + 1), emaLookback, optInTimePeriod, outBegIdx, outNBElement, sc_outRealMiddleBand);
      retCode = RetCode.SUCCESS;
      if( lagNb1 - 1 - (endIdx - tpStartIdx) != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( outNBElement.value == 0 ) {
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( lagNb2 - outNBElement.value != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      for( i = 0; i < outNBElement.value; i += 1 ) {
         middle = sc_outRealMiddleBand[i];
         tempReal = tempATR[i] * optInNbDev;
         sc_outRealUpperBand[i] = middle + tempReal;
         sc_outRealLowerBand[i] = middle - tempReal;
      }
      /* The base's test, the width first: it costs a bar of a moving price least. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( lagNb2 - outNBElement.value != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      if( lagNb0 - outNBElement.value - atrBegIdx.value != 0 ) {
         return RetCode.INTERNAL_ERROR;
      }
      for( i = 0; i < outNBElement.value; i += 1 ) {
         if( sc_outRealUpperBand[i] == sc_outRealLowerBand[i] && tempATR[i] <= 0.00000000000001 * Math.abs(sc_outRealMiddleBand[i]) && Math.abs(sc_outRealMiddleBand[i] - inClose[atrBegIdx.value + i]) <= 0.000000000004 * Math.abs(inClose[atrBegIdx.value + i]) ) {
            sc_outRealUpperBand[i] = inClose[atrBegIdx.value + i];
            sc_outRealMiddleBand[i] = inClose[atrBegIdx.value + i];
            sc_outRealLowerBand[i] = inClose[atrBegIdx.value + i];
         }
      }
      /* Capture the live producer state + sub handles. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInATRPeriod = optInATRPeriod;
      sp.optInNbDev = optInNbDev;
      sp.sub0 = sub0;
      sp.sub1 = sub1;
      sp.sub2 = sub2;
      sp.cur_outRealUpperBand = sc_outRealUpperBand[outNBElement.value - 1];
      sp.cur_outRealMiddleBand = sc_outRealMiddleBand[outNBElement.value - 1];
      sp.cur_outRealLowerBand = sc_outRealLowerBand[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* kcOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   KcStream kcOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, int optInATRPeriod, double optInNbDev, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      KcStream sp = new KcStream(this);
      RetCode retCode = kcOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("KC openAndFill", inHigh.length, startIdx, kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev));
      }
      throw streamFailure("KC openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind kcOpen (composition seam). */
   KcStream kcOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod, int optInATRPeriod, double optInNbDev )
   {
      KcStream sp = new KcStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outRealUpperBand = new double[1];
      double[] sink_outRealMiddleBand = new double[1];
      double[] sink_outRealLowerBand = new double[1];
      RetCode retCode = kcOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("KC open", inHigh.length, startIdx, kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev));
      }
      throw streamFailure("KC open", retCode);
   }
   /**
    * Open a live KC stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#kc} at that bar.
    * <p>The history must hold at least {@code kcLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link Core#REAL_DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public KcStream kcOpen( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, int optInATRPeriod, double optInNbDev )
   {
      requireArgument("KC open", "inHigh", inHigh);
      requireHistory("KC open", inHigh.length);
      requireArgument("KC open", "inLow", inLow);
      requireArgument("KC open", "inClose", inClose);
      requireHistoryLength("KC open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("KC open", "inClose", inClose.length, inHigh.length);
      return kcOpenInternal(inHigh, inLow, inClose, 0, optInTimePeriod, optInATRPeriod, optInNbDev);
   }
   /**
    * {@link Core#kcOpen} that also fills the output array(s) bit-identically
    * to {@link Core#kc} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link KcStream#outRange()}.
    */
   public KcStream kcOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInTimePeriod, int optInATRPeriod, double optInNbDev, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      requireArgument("KC openAndFill", "inHigh", inHigh);
      requireHistory("KC openAndFill", inHigh.length);
      requireArgument("KC openAndFill", "inLow", inLow);
      requireArgument("KC openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("KC openAndFill", inHigh.length, kcLookback(optInTimePeriod, optInATRPeriod, optInNbDev));
      requireHistoryLength("KC openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("KC openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("KC openAndFill", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("KC openAndFill", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("KC openAndFill", "outRealLowerBand", outRealLowerBand, guardOutLen);
      if( outRealUpperBand == inHigh || outRealUpperBand == inLow || outRealUpperBand == inClose || outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == inHigh || outRealMiddleBand == inLow || outRealMiddleBand == inClose || outRealMiddleBand == outRealLowerBand || outRealLowerBand == inHigh || outRealLowerBand == inLow || outRealLowerBand == inClose ) {
         throw streamFailure("KC openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return kcOpenAndFillInternal(inHigh, inLow, inClose, 0, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
   }
