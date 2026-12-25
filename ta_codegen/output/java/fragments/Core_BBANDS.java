/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  JV       Jesus Viver <324122@cienz.unizar.es>
 *  CC       Claude Code (AI assistant)
 *  KM       Kartik Maheshwari
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112400 MF     Template creation.
 *  010503 MF     Fix to always use SMA for the STDDEV (Thanks to JV).
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070626 MF,CC  Fix #99: realign the middle band when the standard
 *                deviation clamps to a later begIdx than the
 *                (period-independent) MAMA lookback, for
 *                optInTimePeriod >= 34.
 *  071126 MF,CC  Split into an SMA fast path (reuses the moving average as the
 *                mean) and a general MA + STDDEV path, so BBANDS streams as a
 *                composition of the TA_MA and TA_STDDEV streams. Bit-identical.
 *  071626 MF,CC  #117 speed optimization: fuse the SMA fast path's moving
 *                average and standard deviation into a single pass. Bit-identical.
 *  071726 MF,CC  #118 SMA-path deviation now uses the cancellation-free variance
 *                (var.c); two recurrences in one pass. Bit-identical.
 *  072426 MF,CC  Lookback is now max(MA, STDDEV) so it is honest for MA types
 *                whose lookback is below the deviation's (MAMA >= 34, and
 *                TA_MAType_DISABLED); required for streaming (issue #93).
 *  082326 MF,CC  #243 the SMA path's TA_EPSILON test on the variance is replaced
 *                by var.c's scale-relative reseed floor; the square root is
 *                unconditional. Bands no longer collapse on a fine tick.
 *  092226 MF,CC  #434 the SMA path's variance step follows var.c.
 *  120526 KM     Avoid scratch allocations when output buffers are separate.
 *  120526 MF,CC  #655 in place, the general path needs no buffer either, and
 *                the stream composes it again. Bit-identical.
 *  120926 MF,CC  #691 C, Rust and C# batch, SMA path: the divide and square root
 *                move out of the bar loop into the band pass; the peak follows
 *                var.c. Bit-identical.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122426 MF,CC  Fix #762. A window of one price has all three bands on it.
 */

   /**
    * Number of leading input bars {@link Core#bbands} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Periods for the MA and standard deviation (default
    *        20; range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDevUp Standard-deviation multiplier for the upper band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInNbDevDn Standard-deviation multiplier for the lower band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInMAType Moving-average type for the middle band (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int bbandsLookback( int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType )
   {
      if( optInMAType == null ) {
         return -1;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      if( optInNbDevUp == REAL_DEFAULT ) {
         optInNbDevUp = 2e0;
      } else if( !(optInNbDevUp >= REAL_MIN && optInNbDevUp <= REAL_MAX) ) {
         return -1;
      }
      if( optInNbDevDn == REAL_DEFAULT ) {
         optInNbDevDn = 2e0;
      } else if( !(optInNbDevDn >= REAL_MIN && optInNbDevDn <= REAL_MAX) ) {
         return -1;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      int maLookback;
      int stddevLookback;
      /* A band value needs BOTH the middle-band moving average and the standard
       * deviation of the outer bands, so the first valid output is the later of the
       * two lookbacks. For every MA type whose lookback is at least
       * optInTimePeriod-1 this equals the MA lookback (unchanged); it rises above it
       * only when the MA lookback is the smaller one - TA_MAType_MAMA at
       * optInTimePeriod >= 34 (constant MAMA lookback 32) and TA_MAType_DISABLED
       * (MA lookback 0, issue #93). Reporting the honest value keeps
       * outBegIdx == lookback: issue #99 kept it at the MA lookback, which
       * under-reported those cases (outBegIdx > lookback) and broke streaming, whose
       * Open is tied to lookback+1. The middle band still begins at the MA's earlier
       * begIdx internally and is realigned to this later bar in bbands() below.
       */
      maLookback = maLookback(optInTimePeriod, optInMAType);
      stddevLookback = stddevLookback(optInTimePeriod, 1.0);
      return (maLookback > stddevLookback) ? maLookback : stddevLookback ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#bbands}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Periods for the MA and standard deviation (default
    *        20; range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDevUp Standard-deviation multiplier for the upper band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInNbDevDn Standard-deviation multiplier for the lower band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInMAType Moving-average type for the middle band (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int bbandsDisplayShift( int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType, int outputIdx )
   {
      if( bbandsLookback( optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 3 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode bbandsImpl( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       double optInNbDevUp,
                       double optInNbDevDn,
                       MAType optInMAType,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outRealUpperBand[],
                       double outRealMiddleBand[],
                       double outRealLowerBand[] )
   {
      RetCode retCode;
      int i;
      int maBegIdx;
      int shiftIdx;
      int firstIdx;
      int j;
      int pairStep;
      double tempReal;
      double tempReal2;
      double[] tempBuffer1;
      double[] tempBuffer2;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDevUp == REAL_DEFAULT ) {
         optInNbDevUp = 2e0;
      } else if( !(optInNbDevUp >= REAL_MIN && optInNbDevUp <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDevDn == REAL_DEFAULT ) {
         optInNbDevDn = 2e0;
      } else if( !(optInNbDevDn >= REAL_MIN && optInNbDevDn <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      if( optInMAType == MAType.SMA ) {
         /* SMA fast path: the middle band (SMA) and the standard deviation share one
          * pass over the window below. Bit-identical to the general MA + STDDEV path
          * (which the stream composes for every MA type).
          *
          * Identify TWO temporary buffers among the outputs so the calculation
          * needs no memory allocation; whenever possible make tempBuffer1 be the
          * middle band output, saving one copy operation.
          */
         if( inReal == outRealUpperBand ) {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealLowerBand;
         } else if( inReal == outRealLowerBand ) {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealUpperBand;
         } else if( inReal == outRealMiddleBand ) {
            tempBuffer1 = outRealLowerBand;
            tempBuffer2 = outRealUpperBand;
         } else {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealUpperBand;
         }
         /* Check that the caller is not doing tricky things.
          * (like using the input buffer in two output!)
          */
         if( tempBuffer1 == inReal || tempBuffer2 == inReal ) {
            return RetCode.BAD_PARAM ;
         }
         /* One pass with two independent recurrences: the SMA running sum (maTotal,
          * mean -> tempBuffer1, bit-identical to TA_MA(SMA)) and the shifted-data
          * variance (-> tempBuffer2, bit-identical to TA_STDDEV/TA_VAR - see var.c).
          * The variance carries its own shift and reseed; the SMA sum is untouched by
          * it. tempBuffer1/2 never alias inReal (checked above).
          */
         double maTotal;
         double maTrailing;
         double shift;
         double varTotal1;
         double varTotal2;
         double meanValue1;
         double variance;
         double _invPeriod;
         double _tempReal;
         double _peakTotal2;
         double t0;
         double t1;
         double t2;
         double t3;
         int _i;
         int _j;
         int _outIdx;
         int _trailingIdx;
         int _windowStart;
         int _lookbackTotal;
         int _barsSinceReseed;
         int _runEndIdx;
         int _resumInterval;
         _lookbackTotal = optInTimePeriod - 1;
         if( startIdx < _lookbackTotal ) {
            startIdx = _lookbackTotal;
         }
         if( startIdx > endIdx ) {
            outBegIdx.value = 0;
            outNBElement.value = 0;
            return RetCode.SUCCESS ;
         }
         _invPeriod = 1.0 / (double)optInTimePeriod;
         _trailingIdx = startIdx - _lookbackTotal;
         shift = inReal[_trailingIdx];
         maTotal = 0.0;
         maTrailing = 0.0;
         varTotal1 = 0.0;
         varTotal2 = 0.0;
         for( _j = _trailingIdx; _j < startIdx; _j += 1 ) {
            maTotal += inReal[_j];
            _tempReal = inReal[_j] - shift;
            varTotal1 += _tempReal;
            _tempReal *= _tempReal;
            varTotal2 += _tempReal;
         }
         _i = startIdx;
         _outIdx = 0;
         _resumInterval = 4096;
         while( _resumInterval < 32 * optInTimePeriod ) {
            _resumInterval <<= 1;
         }
         _runEndIdx = startIdx + _resumInterval - 1;
         _barsSinceReseed = 32 * optInTimePeriod;
         _peakTotal2 = varTotal2;
         double[] _rkD0 = new double[5];
         int[] _rkI0 = new int[4];
         while( _i <= endIdx ) {
            if( _runEndIdx > endIdx ) {
               _runEndIdx = endIdx;
            }
            _peakTotal2 = bbandsImplRun1( _barsSinceReseed, _i, _invPeriod, _lookbackTotal, _outIdx, _peakTotal2, _runEndIdx, _trailingIdx, inReal, maTotal, maTrailing, optInTimePeriod, shift, tempBuffer1, tempBuffer2, varTotal1, varTotal2, _rkD0, _rkI0 );
            _barsSinceReseed = _rkI0[0];
            _i = _rkI0[1];
            _outIdx = _rkI0[2];
            _trailingIdx = _rkI0[3];
            maTotal = _rkD0[0];
            maTrailing = _rkD0[1];
            shift = _rkD0[2];
            varTotal1 = _rkD0[3];
            varTotal2 = _rkD0[4];
            /* sma.c's re-sum of the previous window, in its order. */
            if( _i <= endIdx ) {
               t0 = maTrailing;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               _j = _i - _lookbackTotal;
               while( _j + 3 < _i ) {
                  t1 += inReal[_j];
                  t2 += inReal[_j + 1];
                  t3 += inReal[_j + 2];
                  t0 += inReal[_j + 3];
                  _j += 4;
               }
               if( _j < _i ) {
                  t1 += inReal[_j];
               }
               if( _j + 1 < _i ) {
                  t2 += inReal[_j + 1];
               }
               if( _j + 2 < _i ) {
                  t3 += inReal[_j + 2];
               }
               for( _j = optInTimePeriod & 3; _j > 0; _j -= 1 ) {
                  _tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = _tempReal;
               }
               maTotal = t0 + t1 + (t2 + t3);
               _runEndIdx = _i + _resumInterval - 1;
            }
         }
         outNBElement.value = _outIdx;
         outBegIdx.value = startIdx;
         /* Copy the MA calculation into the middle band ouput, unless
          * the calculation was done into it already!
          */
         if( tempBuffer1 != outRealMiddleBand ) {
            System.arraycopy(tempBuffer1, 0, outRealMiddleBand, 0, outNBElement.value * 1);
         }
         /* Now do a tight loop to calculate the upper/lower band at the same time.
          * Store the lower band first: Java's C2 leaves this loop scalar when the
          * upper band is stored last.
          */
         if( optInNbDevUp == optInNbDevDn ) {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = tempBuffer2[i] * optInNbDevUp;
               tempReal2 = outRealMiddleBand[i];
               outRealLowerBand[i] = tempReal2 - tempReal;
               outRealUpperBand[i] = tempReal2 + tempReal;
            }
         } else {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = tempBuffer2[i];
               tempReal2 = outRealMiddleBand[i];
               outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
               outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
            }
         }
         return RetCode.SUCCESS ;
      }
      /* General path (every MA type other than SMA): the middle band is the moving
       * average and the deviation is the standard deviation of the input, combined
       * at the same bar.
       */
      /* Nothing to produce: the range ends before the lookback. Return before
       * touching anything.
       *
       * Without this the moving average below runs first, and for the MA types whose
       * lookback is BELOW the deviation's - TA_MAType_DISABLED (MA lookback 0) and
       * TA_MAType_MAMA at optInTimePeriod >= 34 - it reads the whole range and
       * computes a middle band the empty standard deviation then discards.
       * Observably identical (the empty deviation already yields 0,0 here), but it
       * is the difference between "a range that ends before the lookback reads nothing"
       * being true of this function and being false: with a caller-supplied inReal
       * that stops short of endIdx, that discarded work is an out-of-bounds read.
       * The SMA fast path above needs no such guard - its own lookback IS the
       * deviation's, so its clamp already covers it. Pinned by the zero-length
       * no-I/O probe over every guarded core, at every MA type.
       */
      if( bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* A deviation of 0 is a window of one price. An average that has settled on
       * it is a rounding away, which would leave the price outside its own bands
       * (#762): take the price. A recursive average still catching up is not
       * within rounding, and stays. Such a window holds an equal pair at any step
       * below the period, so testing one pair per step misses none.
       */
      /* The moving average begins no earlier than the deviation, so both fit the
       * outputs and are computed straight into them. Neither goes into the output
       * that is the input: the search reads the price.
       */
      if( startIdx >= stddevLookback(optInTimePeriod, 1.0) || maLookback(optInTimePeriod, optInMAType) >= stddevLookback(optInTimePeriod, 1.0) ) {
         if( inReal == outRealUpperBand ) {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealLowerBand;
         } else if( inReal == outRealMiddleBand ) {
            tempBuffer1 = outRealLowerBand;
            tempBuffer2 = outRealUpperBand;
         } else {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealUpperBand;
         }
         OutRange _xr0 = ma(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, tempBuffer1);
         outBegIdx.value = _xr0.begIdx();
         outNBElement.value = _xr0.count();
         retCode = RetCode.SUCCESS;
         if( outNBElement.value == 0 ) {
            outNBElement.value = 0;
            return retCode ;
         }
         OutRange _xr1 = stddev(outBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, tempBuffer2);
         outBegIdx.value = _xr1.begIdx();
         outNBElement.value = _xr1.count();
         retCode = RetCode.SUCCESS;
         firstIdx = outBegIdx.value;
         pairStep = optInTimePeriod - 1;
         i = 0;
         while( i < outNBElement.value ) {
            if( inReal[firstIdx + i] == inReal[firstIdx + i - 1] ) {
               for( j = i; j < outNBElement.value && (j < i + pairStep || tempBuffer2[j] <= 0.0); j += 1 ) {
                  if( tempBuffer2[j] <= 0.0 && Math.abs(tempBuffer1[j] - inReal[firstIdx + j]) <= 0.000000000004 * Math.abs(inReal[firstIdx + j]) ) {
                     tempBuffer1[j] = inReal[firstIdx + j];
                  }
               }
               i = j;
            } else {
               i += pairStep;
            }
         }
         if( tempBuffer1 != outRealMiddleBand ) {
            System.arraycopy(tempBuffer1, 0, outRealMiddleBand, 0, outNBElement.value * 1);
         }
         if( tempBuffer2 != outRealUpperBand ) {
            System.arraycopy(tempBuffer2, 0, outRealUpperBand, 0, outNBElement.value * 1);
         }
         if( optInNbDevUp == optInNbDevDn ) {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = outRealUpperBand[i] * optInNbDevUp;
               tempReal2 = outRealMiddleBand[i];
               outRealUpperBand[i] = tempReal2 + tempReal;
               outRealLowerBand[i] = tempReal2 - tempReal;
            }
         } else {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = outRealUpperBand[i];
               tempReal2 = outRealMiddleBand[i];
               outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
               outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
            }
         }
         return RetCode.SUCCESS ;
      }
      /* The moving average begins earlier and has more values than the outputs
       * hold, so it alone gets a buffer.
       */
      if( inReal == outRealUpperBand ) {
         tempBuffer2 = outRealLowerBand;
      } else {
         tempBuffer2 = outRealUpperBand;
      }
      tempBuffer1 = new double[(int)((endIdx - startIdx + 1) * 1)];
      OutRange _xr2 = ma(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, tempBuffer1);
      outBegIdx.value = _xr2.begIdx();
      outNBElement.value = _xr2.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outNBElement.value = 0;
         return retCode ;
      }
      /* Remember where the moving average begins, to realign it below. */
      maBegIdx = outBegIdx.value;
      OutRange _xr3 = stddev(outBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, tempBuffer2);
      outBegIdx.value = _xr3.begIdx();
      outNBElement.value = _xr3.count();
      retCode = RetCode.SUCCESS;
      /* The standard deviation (lookback optInTimePeriod-1) clamps to a later
       * begIdx than the moving average did - as with TA_MAType_MAMA (constant
       * lookback 32) and optInTimePeriod >= 34 - so read the moving average from
       * that shift, pairing both at the same bar. The guarded subtraction keeps
       * shiftIdx non-negative even when the standard deviation produced no output
       * (an empty range leaves *outBegIdx at 0).
       */
      if( outBegIdx.value > maBegIdx ) {
         shiftIdx = outBegIdx.value - maBegIdx;
      } else {
         shiftIdx = 0;
      }
      firstIdx = outBegIdx.value;
      pairStep = optInTimePeriod - 1;
      i = 0;
      while( i < outNBElement.value ) {
         if( inReal[firstIdx + i] == inReal[firstIdx + i - 1] ) {
            for( j = i; j < outNBElement.value && (j < i + pairStep || tempBuffer2[j] <= 0.0); j += 1 ) {
               if( tempBuffer2[j] <= 0.0 && Math.abs(tempBuffer1[j + shiftIdx] - inReal[firstIdx + j]) <= 0.000000000004 * Math.abs(inReal[firstIdx + j]) ) {
                  tempBuffer1[j + shiftIdx] = inReal[firstIdx + j];
               }
            }
            i = j;
         } else {
            i += pairStep;
         }
      }
      System.arraycopy(tempBuffer1, shiftIdx, outRealMiddleBand, 0, outNBElement.value * 1);
      if( tempBuffer2 != outRealUpperBand ) {
         System.arraycopy(tempBuffer2, 0, outRealUpperBand, 0, outNBElement.value * 1);
      }
      if( optInNbDevUp == optInNbDevDn ) {
         for( i = 0; i < outNBElement.value; i += 1 ) {
            tempReal = outRealUpperBand[i] * optInNbDevUp;
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = tempReal2 + tempReal;
            outRealLowerBand[i] = tempReal2 - tempReal;
         }
      } else {
         for( i = 0; i < outNBElement.value; i += 1 ) {
            tempReal = outRealUpperBand[i];
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
            outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
         }
      }
      return RetCode.SUCCESS ;
   }
   private static double bbandsImplRun1( int _barsSinceReseed, int _i, double _invPeriod, int _lookbackTotal, int _outIdx, double _peakTotal2, int _runEndIdx, int _trailingIdx, double[] inReal, double maTotal, double maTrailing, int optInTimePeriod, double shift, double[] tempBuffer1, double[] tempBuffer2, double varTotal1, double varTotal2, double[] _rkD, int[] _rkI )
   {
      int _j = 0;
      double _tempReal = 0;
      int _windowStart = 0;
      double meanValue1 = 0;
      double variance = 0;
      do {
         maTotal += inReal[_i] - maTrailing;
         _tempReal = inReal[_i] - shift;
         varTotal1 += _tempReal;
         _tempReal *= _tempReal;
         varTotal2 += _tempReal;
         _peakTotal2 = (varTotal2 > _peakTotal2) ? varTotal2 : _peakTotal2;
         meanValue1 = varTotal1 * _invPeriod;
         variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
         tempBuffer1[_outIdx] = maTotal / optInTimePeriod;
         maTrailing = inReal[_trailingIdx];
         _tempReal = inReal[_trailingIdx] - shift;
         varTotal1 -= _tempReal;
         _tempReal *= _tempReal;
         varTotal2 -= _tempReal;
         _trailingIdx += 1;
         _barsSinceReseed -= 1;
         if( variance < 0.000001 * (_peakTotal2 * _invPeriod) || _barsSinceReseed <= 0 ) {
            _barsSinceReseed = 32 * optInTimePeriod;
            _windowStart = _i - _lookbackTotal;
            _tempReal = 0.0;
            for( _j = _windowStart; _j <= _i; _j += 1 ) {
               _tempReal += inReal[_j];
            }
            shift = _tempReal * _invPeriod;
            varTotal1 = 0.0;
            varTotal2 = 0.0;
            for( _j = _windowStart; _j <= _i; _j += 1 ) {
               _tempReal = inReal[_j] - shift;
               varTotal1 += _tempReal;
               _tempReal *= _tempReal;
               varTotal2 += _tempReal;
            }
            meanValue1 = varTotal1 * _invPeriod;
            variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
            if( variance < 0.000001 * (varTotal2 * _invPeriod) ) {
               shift = inReal[_i];
               varTotal1 = 0.0;
               varTotal2 = 0.0;
               for( _j = _windowStart; _j <= _i; _j += 1 ) {
                  _tempReal = inReal[_j] - shift;
                  varTotal1 += _tempReal;
                  _tempReal *= _tempReal;
                  varTotal2 += _tempReal;
               }
               meanValue1 = varTotal1 * _invPeriod;
               variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
            }
            _peakTotal2 = varTotal2;
            /* The floor from var.c, verbatim: it owns the sign, so the
             * square root below can be unconditional.
             */
            if( variance < 0.000000000001 * (varTotal2 * _invPeriod) ) {
               variance = 0.0;
            }
            _tempReal = inReal[_windowStart] - shift;
            varTotal1 -= _tempReal;
            _tempReal *= _tempReal;
            varTotal2 -= _tempReal;
         }
         /* The TA_EPSILON test that used to stand here compared a SQUARED
          * quantity to a fixed 1e-14 and flattened all three bands onto each
          * other for any finely quoted series (#243). What replaces it skips
          * the root ONLY where the answer is already known, because the
          * rebuild above has made it exactly 0 -- worth doing because
          * this root, unlike stddev.c's, sits in the fused loop with a
          * carried dependency and cannot vectorize, so running it on flat
          * input cost 1.59x.
          *
          * `!= 0.0` and not `> 0.0`: the two differ only on NaN, and `> 0.0`
          * sends it to the false arm, which would emit a zero-width band
          * where stddev.c, BBANDS' own non-SMA paths and BBANDS_Open all
          * return NaN. Reaching it needs a squared deviation to overflow
          * (|x| ~ 1.3e154, far outside TA_REAL_MAX), so nothing in the
          * declared domain can tell the two apart -- but there is no reason
          * to buy the disagreement, and `!= 0.0` is what this is for.
          */
         if( variance != 0.0 ) {
            tempBuffer2[_outIdx] = Math.sqrt(variance);
         } else {
            /* Every bar of the window is this price. The running sum's
             * mean is a rounding away from it, which would leave the
             * price outside its own bands (#762).
             */
            tempBuffer2[_outIdx] = 0.0;
            tempBuffer1[_outIdx] = inReal[_i];
         }
         _outIdx += 1;
         _i += 1;
      } while( _i <= _runEndIdx );
      _rkI[0] = _barsSinceReseed;
      _rkI[1] = _i;
      _rkI[2] = _outIdx;
      _rkI[3] = _trailingIdx;
      _rkD[0] = maTotal;
      _rkD[1] = maTrailing;
      _rkD[2] = shift;
      _rkD[3] = varTotal1;
      _rkD[4] = varTotal2;
      return _peakTotal2;
   }
   RetCode bbandsImpl( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       double optInNbDevUp,
                       double optInNbDevDn,
                       MAType optInMAType,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outRealUpperBand[],
                       double outRealMiddleBand[],
                       double outRealLowerBand[] )
   {
      RetCode retCode;
      int i;
      int maBegIdx;
      int shiftIdx;
      int firstIdx;
      int j;
      int pairStep;
      double tempReal;
      double tempReal2;
      double[] tempBuffer1;
      double[] tempBuffer2;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDevUp == REAL_DEFAULT ) {
         optInNbDevUp = 2e0;
      } else if( !(optInNbDevUp >= REAL_MIN && optInNbDevUp <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDevDn == REAL_DEFAULT ) {
         optInNbDevDn = 2e0;
      } else if( !(optInNbDevDn >= REAL_MIN && optInNbDevDn <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == outRealLowerBand ) {
         return RetCode.BAD_PARAM ;
      }
      if( optInMAType == MAType.SMA ) {
         if( false ) {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealLowerBand;
         } else if( false ) {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealUpperBand;
         } else if( false ) {
            tempBuffer1 = outRealLowerBand;
            tempBuffer2 = outRealUpperBand;
         } else {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealUpperBand;
         }
         if( false || false ) {
            return RetCode.BAD_PARAM ;
         }
         double maTotal;
         double maTrailing;
         double shift;
         double varTotal1;
         double varTotal2;
         double meanValue1;
         double variance;
         double _invPeriod;
         double _tempReal;
         double _peakTotal2;
         double t0;
         double t1;
         double t2;
         double t3;
         int _i;
         int _j;
         int _outIdx;
         int _trailingIdx;
         int _windowStart;
         int _lookbackTotal;
         int _barsSinceReseed;
         int _runEndIdx;
         int _resumInterval;
         _lookbackTotal = optInTimePeriod - 1;
         if( startIdx < _lookbackTotal ) {
            startIdx = _lookbackTotal;
         }
         if( startIdx > endIdx ) {
            outBegIdx.value = 0;
            outNBElement.value = 0;
            return RetCode.SUCCESS ;
         }
         _invPeriod = 1.0 / (double)optInTimePeriod;
         _trailingIdx = startIdx - _lookbackTotal;
         shift = (double)inReal[_trailingIdx];
         maTotal = 0.0;
         maTrailing = 0.0;
         varTotal1 = 0.0;
         varTotal2 = 0.0;
         for( _j = _trailingIdx; _j < startIdx; _j += 1 ) {
            maTotal += (double)inReal[_j];
            _tempReal = (double)inReal[_j] - shift;
            varTotal1 += _tempReal;
            _tempReal *= _tempReal;
            varTotal2 += _tempReal;
         }
         _i = startIdx;
         _outIdx = 0;
         _resumInterval = 4096;
         while( _resumInterval < 32 * optInTimePeriod ) {
            _resumInterval <<= 1;
         }
         _runEndIdx = startIdx + _resumInterval - 1;
         _barsSinceReseed = 32 * optInTimePeriod;
         _peakTotal2 = varTotal2;
         double[] _rkD0 = new double[5];
         int[] _rkI0 = new int[4];
         while( _i <= endIdx ) {
            if( _runEndIdx > endIdx ) {
               _runEndIdx = endIdx;
            }
            _peakTotal2 = bbandsImplSRun1( _barsSinceReseed, _i, _invPeriod, _lookbackTotal, _outIdx, _peakTotal2, _runEndIdx, _trailingIdx, inReal, maTotal, maTrailing, optInTimePeriod, shift, tempBuffer1, tempBuffer2, varTotal1, varTotal2, _rkD0, _rkI0 );
            _barsSinceReseed = _rkI0[0];
            _i = _rkI0[1];
            _outIdx = _rkI0[2];
            _trailingIdx = _rkI0[3];
            maTotal = _rkD0[0];
            maTrailing = _rkD0[1];
            shift = _rkD0[2];
            varTotal1 = _rkD0[3];
            varTotal2 = _rkD0[4];
            if( _i <= endIdx ) {
               t0 = maTrailing;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               _j = _i - _lookbackTotal;
               while( _j + 3 < _i ) {
                  t1 += (double)inReal[_j];
                  t2 += (double)inReal[_j + 1];
                  t3 += (double)inReal[_j + 2];
                  t0 += (double)inReal[_j + 3];
                  _j += 4;
               }
               if( _j < _i ) {
                  t1 += (double)inReal[_j];
               }
               if( _j + 1 < _i ) {
                  t2 += (double)inReal[_j + 1];
               }
               if( _j + 2 < _i ) {
                  t3 += (double)inReal[_j + 2];
               }
               for( _j = optInTimePeriod & 3; _j > 0; _j -= 1 ) {
                  _tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = _tempReal;
               }
               maTotal = t0 + t1 + (t2 + t3);
               _runEndIdx = _i + _resumInterval - 1;
            }
         }
         outNBElement.value = _outIdx;
         outBegIdx.value = startIdx;
         if( tempBuffer1 != outRealMiddleBand ) {
            System.arraycopy(tempBuffer1, 0, outRealMiddleBand, 0, outNBElement.value * 1);
         }
         if( optInNbDevUp == optInNbDevDn ) {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = tempBuffer2[i] * optInNbDevUp;
               tempReal2 = outRealMiddleBand[i];
               outRealLowerBand[i] = tempReal2 - tempReal;
               outRealUpperBand[i] = tempReal2 + tempReal;
            }
         } else {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = tempBuffer2[i];
               tempReal2 = outRealMiddleBand[i];
               outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
               outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
            }
         }
         return RetCode.SUCCESS ;
      }
      if( bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( startIdx >= stddevLookback(optInTimePeriod, 1.0) || maLookback(optInTimePeriod, optInMAType) >= stddevLookback(optInTimePeriod, 1.0) ) {
         if( false ) {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealLowerBand;
         } else if( false ) {
            tempBuffer1 = outRealLowerBand;
            tempBuffer2 = outRealUpperBand;
         } else {
            tempBuffer1 = outRealMiddleBand;
            tempBuffer2 = outRealUpperBand;
         }
         OutRange _xr0 = ma(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, tempBuffer1);
         outBegIdx.value = _xr0.begIdx();
         outNBElement.value = _xr0.count();
         retCode = RetCode.SUCCESS;
         if( outNBElement.value == 0 ) {
            outNBElement.value = 0;
            return retCode ;
         }
         OutRange _xr1 = stddev(outBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, tempBuffer2);
         outBegIdx.value = _xr1.begIdx();
         outNBElement.value = _xr1.count();
         retCode = RetCode.SUCCESS;
         firstIdx = outBegIdx.value;
         pairStep = optInTimePeriod - 1;
         i = 0;
         while( i < outNBElement.value ) {
            if( (double)inReal[firstIdx + i] == (double)inReal[firstIdx + i - 1] ) {
               for( j = i; j < outNBElement.value && (j < i + pairStep || tempBuffer2[j] <= 0.0); j += 1 ) {
                  if( tempBuffer2[j] <= 0.0 && Math.abs(tempBuffer1[j] - (double)inReal[firstIdx + j]) <= 0.000000000004 * Math.abs((double)inReal[firstIdx + j]) ) {
                     tempBuffer1[j] = (double)inReal[firstIdx + j];
                  }
               }
               i = j;
            } else {
               i += pairStep;
            }
         }
         if( tempBuffer1 != outRealMiddleBand ) {
            System.arraycopy(tempBuffer1, 0, outRealMiddleBand, 0, outNBElement.value * 1);
         }
         if( tempBuffer2 != outRealUpperBand ) {
            System.arraycopy(tempBuffer2, 0, outRealUpperBand, 0, outNBElement.value * 1);
         }
         if( optInNbDevUp == optInNbDevDn ) {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = outRealUpperBand[i] * optInNbDevUp;
               tempReal2 = outRealMiddleBand[i];
               outRealUpperBand[i] = tempReal2 + tempReal;
               outRealLowerBand[i] = tempReal2 - tempReal;
            }
         } else {
            for( i = 0; i < outNBElement.value; i += 1 ) {
               tempReal = outRealUpperBand[i];
               tempReal2 = outRealMiddleBand[i];
               outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
               outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
            }
         }
         return RetCode.SUCCESS ;
      }
      if( false ) {
         tempBuffer2 = outRealLowerBand;
      } else {
         tempBuffer2 = outRealUpperBand;
      }
      tempBuffer1 = new double[(int)((endIdx - startIdx + 1) * 1)];
      OutRange _xr2 = ma(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, tempBuffer1);
      outBegIdx.value = _xr2.begIdx();
      outNBElement.value = _xr2.count();
      retCode = RetCode.SUCCESS;
      if( outNBElement.value == 0 ) {
         outNBElement.value = 0;
         return retCode ;
      }
      maBegIdx = outBegIdx.value;
      OutRange _xr3 = stddev(outBegIdx.value, endIdx, inReal, optInTimePeriod, 1.0, tempBuffer2);
      outBegIdx.value = _xr3.begIdx();
      outNBElement.value = _xr3.count();
      retCode = RetCode.SUCCESS;
      if( outBegIdx.value > maBegIdx ) {
         shiftIdx = outBegIdx.value - maBegIdx;
      } else {
         shiftIdx = 0;
      }
      firstIdx = outBegIdx.value;
      pairStep = optInTimePeriod - 1;
      i = 0;
      while( i < outNBElement.value ) {
         if( (double)inReal[firstIdx + i] == (double)inReal[firstIdx + i - 1] ) {
            for( j = i; j < outNBElement.value && (j < i + pairStep || tempBuffer2[j] <= 0.0); j += 1 ) {
               if( tempBuffer2[j] <= 0.0 && Math.abs(tempBuffer1[j + shiftIdx] - (double)inReal[firstIdx + j]) <= 0.000000000004 * Math.abs((double)inReal[firstIdx + j]) ) {
                  tempBuffer1[j + shiftIdx] = (double)inReal[firstIdx + j];
               }
            }
            i = j;
         } else {
            i += pairStep;
         }
      }
      System.arraycopy(tempBuffer1, shiftIdx, outRealMiddleBand, 0, outNBElement.value * 1);
      if( tempBuffer2 != outRealUpperBand ) {
         System.arraycopy(tempBuffer2, 0, outRealUpperBand, 0, outNBElement.value * 1);
      }
      if( optInNbDevUp == optInNbDevDn ) {
         for( i = 0; i < outNBElement.value; i += 1 ) {
            tempReal = outRealUpperBand[i] * optInNbDevUp;
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = tempReal2 + tempReal;
            outRealLowerBand[i] = tempReal2 - tempReal;
         }
      } else {
         for( i = 0; i < outNBElement.value; i += 1 ) {
            tempReal = outRealUpperBand[i];
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
            outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
         }
      }
      return RetCode.SUCCESS ;
   }
   private static double bbandsImplSRun1( int _barsSinceReseed, int _i, double _invPeriod, int _lookbackTotal, int _outIdx, double _peakTotal2, int _runEndIdx, int _trailingIdx, float[] inReal, double maTotal, double maTrailing, int optInTimePeriod, double shift, double[] tempBuffer1, double[] tempBuffer2, double varTotal1, double varTotal2, double[] _rkD, int[] _rkI )
   {
      int _j = 0;
      double _tempReal = 0;
      int _windowStart = 0;
      double meanValue1 = 0;
      double variance = 0;
      do {
         maTotal += (double)inReal[_i] - maTrailing;
         _tempReal = (double)inReal[_i] - shift;
         varTotal1 += _tempReal;
         _tempReal *= _tempReal;
         varTotal2 += _tempReal;
         _peakTotal2 = (varTotal2 > _peakTotal2) ? varTotal2 : _peakTotal2;
         meanValue1 = varTotal1 * _invPeriod;
         variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
         tempBuffer1[_outIdx] = maTotal / optInTimePeriod;
         maTrailing = (double)inReal[_trailingIdx];
         _tempReal = (double)inReal[_trailingIdx] - shift;
         varTotal1 -= _tempReal;
         _tempReal *= _tempReal;
         varTotal2 -= _tempReal;
         _trailingIdx += 1;
         _barsSinceReseed -= 1;
         if( variance < 0.000001 * (_peakTotal2 * _invPeriod) || _barsSinceReseed <= 0 ) {
            _barsSinceReseed = 32 * optInTimePeriod;
            _windowStart = _i - _lookbackTotal;
            _tempReal = 0.0;
            for( _j = _windowStart; _j <= _i; _j += 1 ) {
               _tempReal += (double)inReal[_j];
            }
            shift = _tempReal * _invPeriod;
            varTotal1 = 0.0;
            varTotal2 = 0.0;
            for( _j = _windowStart; _j <= _i; _j += 1 ) {
               _tempReal = (double)inReal[_j] - shift;
               varTotal1 += _tempReal;
               _tempReal *= _tempReal;
               varTotal2 += _tempReal;
            }
            meanValue1 = varTotal1 * _invPeriod;
            variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
            if( variance < 0.000001 * (varTotal2 * _invPeriod) ) {
               shift = (double)inReal[_i];
               varTotal1 = 0.0;
               varTotal2 = 0.0;
               for( _j = _windowStart; _j <= _i; _j += 1 ) {
                  _tempReal = (double)inReal[_j] - shift;
                  varTotal1 += _tempReal;
                  _tempReal *= _tempReal;
                  varTotal2 += _tempReal;
               }
               meanValue1 = varTotal1 * _invPeriod;
               variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
            }
            _peakTotal2 = varTotal2;
            if( variance < 0.000000000001 * (varTotal2 * _invPeriod) ) {
               variance = 0.0;
            }
            _tempReal = (double)inReal[_windowStart] - shift;
            varTotal1 -= _tempReal;
            _tempReal *= _tempReal;
            varTotal2 -= _tempReal;
         }
         if( variance != 0.0 ) {
            tempBuffer2[_outIdx] = Math.sqrt(variance);
         } else {
            tempBuffer2[_outIdx] = 0.0;
            tempBuffer1[_outIdx] = (double)inReal[_i];
         }
         _outIdx += 1;
         _i += 1;
      } while( _i <= _runEndIdx );
      _rkI[0] = _barsSinceReseed;
      _rkI[1] = _i;
      _rkI[2] = _outIdx;
      _rkI[3] = _trailingIdx;
      _rkD[0] = maTotal;
      _rkD[1] = maTrailing;
      _rkD[2] = shift;
      _rkD[3] = varTotal1;
      _rkD[4] = varTotal2;
      return _peakTotal2;
   }
   /**
    * Bollinger Bands: a moving-average middle band with upper and lower bands
    * offset by a multiple of the standard deviation. Used to gauge relative
    * price volatility.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/bbands">ta-lib.org/functions/bbands</a>.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#bbandsLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input data series.
    * @param optInTimePeriod Periods for the MA and standard deviation (default
    *        20; range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDevUp Standard-deviation multiplier for the upper band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInNbDevDn Standard-deviation multiplier for the lower band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInMAType Moving-average type for the middle band (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outRealUpperBand Middle band plus nbDevUp standard deviations. Must
    *        hold at least {@code endIdx - max(startIdx, bbandsLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outRealMiddleBand The moving average. Must hold at least
    *        {@code endIdx - max(startIdx, bbandsLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outRealLowerBand Middle band minus nbDevDn standard deviations.
    *        Must hold at least {@code endIdx - max(startIdx, bbandsLookback(...)) + 1}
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
    * @see Core#ma
    * @see Core#stddev
    * @see Core#sma
    */
   public OutRange bbands( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double optInNbDevUp,
                           double optInNbDevDn,
                           MAType optInMAType,
                           double outRealUpperBand[],
                           double outRealMiddleBand[],
                           double outRealLowerBand[] )
   {
      requireIndexRange("BBANDS", startIdx, endIdx);
      requireArgument("BBANDS", "optInMAType", optInMAType);
      int guardStart = clampedStart("BBANDS", startIdx, bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("BBANDS", "inReal", inReal, guardInLen);
      requireLength("BBANDS", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("BBANDS", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("BBANDS", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = bbandsImpl(startIdx, endIdx, inReal, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("BBANDS", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Bollinger Bands: a moving-average middle band with upper and lower bands
    * offset by a multiple of the standard deviation. Used to gauge relative
    * price volatility.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/bbands">ta-lib.org/functions/bbands</a>.
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#bbandsLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input data series.
    * @param optInTimePeriod Periods for the MA and standard deviation (default
    *        20; range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInNbDevUp Standard-deviation multiplier for the upper band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInNbDevDn Standard-deviation multiplier for the lower band
    *        (default 2; {@link Core#REAL_DEFAULT} selects the default).
    * @param optInMAType Moving-average type for the middle band (default 0 =
    *        SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA,
    *        8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA,
    *        16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outRealUpperBand Middle band plus nbDevUp standard deviations. Must
    *        hold at least {@code endIdx - max(startIdx, bbandsLookback(...)) + 1}
    *        values, and never be empty: an empty array is an absent output.
    * @param outRealMiddleBand The moving average. Must hold at least
    *        {@code endIdx - max(startIdx, bbandsLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @param outRealLowerBand Middle band minus nbDevDn standard deviations.
    *        Must hold at least {@code endIdx - max(startIdx, bbandsLookback(...)) + 1}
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
    * @see Core#ma
    * @see Core#stddev
    * @see Core#sma
    */
   public OutRange bbands( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double optInNbDevUp,
                           double optInNbDevDn,
                           MAType optInMAType,
                           double outRealUpperBand[],
                           double outRealMiddleBand[],
                           double outRealLowerBand[] )
   {
      requireIndexRange("BBANDS", startIdx, endIdx);
      requireArgument("BBANDS", "optInMAType", optInMAType);
      int guardStart = clampedStart("BBANDS", startIdx, bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("BBANDS", "inReal", inReal, guardInLen);
      requireLength("BBANDS", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("BBANDS", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("BBANDS", "outRealLowerBand", outRealLowerBand, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = bbandsImpl(startIdx, endIdx, inReal, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("BBANDS", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using bbands_ALT2 for TA_ALT={STREAM,ALL_LANGUAGES} */

   /**
    * A live BBANDS stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#bbands} over the same series.
    * Open with {@link Core#bbandsOpen}; there is no close — the handle is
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
   public static final class BbandsStream {
      private Core core;
      private int optInTimePeriod;
      private double optInNbDevUp;
      private double optInNbDevDn;
      private MAType optInMAType;
      private double cur_outRealUpperBand;
      private double cur_outRealMiddleBand;
      private double cur_outRealLowerBand;
      private int isSma;
      private MaStream sub0;
      private StddevStream sub1;
      private int outRangeBegIdx;
      private int outRangeCount;

      private BbandsStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#bbands} reports over the same bars: the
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
       * by one and nothing else moves — {@link #value(BbandsOut)} keeps answering the previous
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
            throw failure("BBANDS advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private BbandsStream( BbandsStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInNbDevUp = other.optInNbDevUp;
         this.optInNbDevDn = other.optInNbDevDn;
         this.optInMAType = other.optInMAType;
         this.cur_outRealUpperBand = other.cur_outRealUpperBand;
         this.cur_outRealMiddleBand = other.cur_outRealMiddleBand;
         this.cur_outRealLowerBand = other.cur_outRealLowerBand;
         this.isSma = other.isSma;
         this.sub0 = new MaStream(other.sub0);
         this.sub1 = new StddevStream(other.sub1);
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, writing the new current values into the {@code out} the CALLER owns.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value(BbandsOut)} still answers the previous value. Re-feed the bar when a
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
      public void update( double inReal, BbandsOut out ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("BBANDS update", RetCode.OUT_OF_RANGE_END_INDEX);
         requireArgument("BBANDS update", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("BBANDS update", "inReal");
         core.bbandsStepImpl(this, inReal);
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
      public void peek( double inReal, BbandsOut out ) {
         requireArgument("BBANDS peek", "out", out);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("BBANDS peek", "inReal");
         BbandsStream sp = this;
         double tempReal = 0.0;
         double tempReal2 = 0.0;
         double cur_tempMA = 0.0;
         double cur_outRealUpperBand = 0.0;
         double cur_outRealMiddleBand = 0.0;
         double cur_outRealLowerBand = 0.0;
         /* Pipeline the new bar through the sub-streams (batch tail order). */
         cur_tempMA = sp.sub0.peek(inReal);
         cur_outRealUpperBand = sp.sub1.peek(inReal);
         int isSma = sp.isSma;
         /* Combine map (batch tail, per bar). */
         tempReal2 = cur_tempMA;
         if( cur_outRealUpperBand <= 0.0 && (isSma != 0 || Math.abs(tempReal2 - inReal) <= 0.000000000004 * Math.abs(inReal)) ) {
            tempReal2 = inReal;
         }
         cur_outRealMiddleBand = tempReal2;
         /* Combine map (batch tail, per bar). */
         if( sp.optInNbDevUp == sp.optInNbDevDn ) {
            tempReal = cur_outRealUpperBand * sp.optInNbDevUp;
            tempReal2 = cur_outRealMiddleBand;
            cur_outRealUpperBand = tempReal2 + tempReal;
            cur_outRealLowerBand = tempReal2 - tempReal;
         } else {
            tempReal = cur_outRealUpperBand;
            tempReal2 = cur_outRealMiddleBand;
            cur_outRealUpperBand = Math.fma(tempReal, sp.optInNbDevUp, tempReal2);
            cur_outRealLowerBand = tempReal2 - tempReal * sp.optInNbDevDn;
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
      public void value( BbandsOut out ) {
         requireArgument("BBANDS value", "out", out);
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
      public BbandsStream clone() {
         return new BbandsStream(this);
      }
   }

   /**
    * The outputs of one BBANDS bar, written by the stream into an object the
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
   public static final class BbandsOut {
      /** Middle band plus nbDevUp standard deviations. */
      public double realUpperBand;
      /** The moving average. */
      public double realMiddleBand;
      /** Middle band minus nbDevDn standard deviations. */
      public double realLowerBand;
   }
   private void bbandsStepImpl( BbandsStream sp, double inReal )
   {
      double tempReal = 0.0;
      double tempReal2 = 0.0;
      double cur_tempMA = 0.0;
      double cur_outRealUpperBand = 0.0;
      double cur_outRealMiddleBand = 0.0;
      double cur_outRealLowerBand = 0.0;
      /* Pipeline the new bar through the sub-streams (batch tail order). */
      cur_tempMA = sp.sub0.update(inReal);
      cur_outRealUpperBand = sp.sub1.update(inReal);
      int isSma = sp.isSma;
      /* Combine map (batch tail, per bar). */
      tempReal2 = cur_tempMA;
      if( cur_outRealUpperBand <= 0.0 && (isSma != 0 || Math.abs(tempReal2 - inReal) <= 0.000000000004 * Math.abs(inReal)) ) {
         tempReal2 = inReal;
      }
      cur_outRealMiddleBand = tempReal2;
      /* Combine map (batch tail, per bar). */
      if( sp.optInNbDevUp == sp.optInNbDevDn ) {
         tempReal = cur_outRealUpperBand * sp.optInNbDevUp;
         tempReal2 = cur_outRealMiddleBand;
         cur_outRealUpperBand = tempReal2 + tempReal;
         cur_outRealLowerBand = tempReal2 - tempReal;
      } else {
         tempReal = cur_outRealUpperBand;
         tempReal2 = cur_outRealMiddleBand;
         cur_outRealUpperBand = Math.fma(tempReal, sp.optInNbDevUp, tempReal2);
         cur_outRealLowerBand = tempReal2 - tempReal * sp.optInNbDevDn;
      }
      sp.cur_outRealUpperBand = cur_outRealUpperBand;
      sp.cur_outRealMiddleBand = cur_outRealMiddleBand;
      sp.cur_outRealLowerBand = cur_outRealLowerBand;
   }
   private RetCode bbandsOpenImpl( BbandsStream sp, double inReal[], int startIdx, int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[], int outStride )
   {
      RetCode retCode;
      int i;
      int firstIdx;
      MInteger maBegIdx = new MInteger();
      MInteger maNbElement = new MInteger();
      int offset;
      int isSma;
      double tempReal = 0;
      double tempReal2 = 0;
      double[] tempMA;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 20;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDevUp == REAL_DEFAULT ) {
         optInNbDevUp = 2e0;
      } else if( !(optInNbDevUp >= REAL_MIN && optInNbDevUp <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( optInNbDevDn == REAL_DEFAULT ) {
         optInNbDevDn = 2e0;
      } else if( !(optInNbDevDn >= REAL_MIN && optInNbDevDn <= REAL_MAX) ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( historyLen < bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      double[] sc_outRealUpperBand = outStride == 1 ? outRealUpperBand : new double[historyLen];
      double[] sc_outRealMiddleBand = outStride == 1 ? outRealMiddleBand : new double[historyLen];
      double[] sc_outRealLowerBand = outStride == 1 ? outRealLowerBand : new double[historyLen];
      if( bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      tempMA = new double[(int)((endIdx - startIdx + 1) * 1)];
      /* Sub-stream 0: ma over `inReal`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      MaStream sub0 = maOpenAndFillInternal(inReal, startIdx, optInTimePeriod, optInMAType, maBegIdx, maNbElement, tempMA);
      retCode = RetCode.SUCCESS;
      /* Sub-stream 1: stddev over `inReal`, warmed from bar 0 up to the
       * sub-call's own startIdx (the seeding point). */
      StddevStream sub1 = stddevOpenAndFillInternal(inReal, maBegIdx.value, optInTimePeriod, 1.0, outBegIdx, outNBElement, sc_outRealUpperBand);
      retCode = RetCode.SUCCESS;
      offset = maNbElement.value - outNBElement.value;
      firstIdx = outBegIdx.value;
      /* As the batch bodies: on a window of one price the band is the price. */
      isSma = (optInMAType == MAType.SMA) ? 1 : 0;
      for( i = 0; i < outNBElement.value; i += 1 ) {
         tempReal2 = tempMA[i + offset];
         if( sc_outRealUpperBand[i] <= 0.0 && (isSma != 0 || Math.abs(tempReal2 - inReal[firstIdx + i]) <= 0.000000000004 * Math.abs(inReal[firstIdx + i])) ) {
            tempReal2 = inReal[firstIdx + i];
         }
         sc_outRealMiddleBand[i] = tempReal2;
      }
      if( optInNbDevUp == optInNbDevDn ) {
         for( i = 0; i < outNBElement.value; i += 1 ) {
            tempReal = sc_outRealUpperBand[i] * optInNbDevUp;
            tempReal2 = sc_outRealMiddleBand[i];
            sc_outRealUpperBand[i] = tempReal2 + tempReal;
            sc_outRealLowerBand[i] = tempReal2 - tempReal;
         }
      } else {
         for( i = 0; i < outNBElement.value; i += 1 ) {
            tempReal = sc_outRealUpperBand[i];
            tempReal2 = sc_outRealMiddleBand[i];
            sc_outRealUpperBand[i] = Math.fma(tempReal, optInNbDevUp, tempReal2);
            sc_outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
         }
      }
      /* Capture the live producer state + sub handles. */
      if( outNBElement.value < 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInNbDevUp = optInNbDevUp;
      sp.optInNbDevDn = optInNbDevDn;
      sp.optInMAType = optInMAType;
      sp.sub0 = sub0;
      sp.sub1 = sub1;
      sp.isSma = isSma;
      sp.cur_outRealUpperBand = sc_outRealUpperBand[outNBElement.value - 1];
      sp.cur_outRealMiddleBand = sc_outRealMiddleBand[outNBElement.value - 1];
      sp.cur_outRealLowerBand = sc_outRealLowerBand[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* bbandsOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   BbandsStream bbandsOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      BbandsStream sp = new BbandsStream(this);
      RetCode retCode = bbandsOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("BBANDS openAndFill", inReal.length, startIdx, bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType));
      }
      throw streamFailure("BBANDS openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind bbandsOpen (composition seam). */
   BbandsStream bbandsOpenInternal( double inReal[], int startIdx, int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType )
   {
      BbandsStream sp = new BbandsStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outRealUpperBand = new double[1];
      double[] sink_outRealMiddleBand = new double[1];
      double[] sink_outRealLowerBand = new double[1];
      RetCode retCode = bbandsOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("BBANDS open", inReal.length, startIdx, bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType));
      }
      throw streamFailure("BBANDS open", retCode);
   }
   /**
    * Open a live BBANDS stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#bbands} at that bar.
    * <p>The history must hold at least {@code bbandsLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE}, {@link Core#REAL_DEFAULT} and
    * {@link MAType#DEFAULT} select a parameter's documented default, as in
    * the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public BbandsStream bbandsOpen( double inReal[], int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType )
   {
      requireArgument("BBANDS open", "inReal", inReal);
      requireHistory("BBANDS open", inReal.length);
      requireArgument("BBANDS open", "optInMAType", optInMAType);
      return bbandsOpenInternal(inReal, 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
   }
   /**
    * {@link Core#bbandsOpen} that also fills the output array(s) bit-identically
    * to {@link Core#bbands} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link BbandsStream#outRange()}.
    */
   public BbandsStream bbandsOpenAndFill( double inReal[], int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, MAType optInMAType, double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
   {
      requireArgument("BBANDS openAndFill", "inReal", inReal);
      requireHistory("BBANDS openAndFill", inReal.length);
      requireArgument("BBANDS openAndFill", "optInMAType", optInMAType);
      int guardOutLen = openFillCount("BBANDS openAndFill", inReal.length, bbandsLookback(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType));
      requireLength("BBANDS openAndFill", "outRealUpperBand", outRealUpperBand, guardOutLen);
      requireLength("BBANDS openAndFill", "outRealMiddleBand", outRealMiddleBand, guardOutLen);
      requireLength("BBANDS openAndFill", "outRealLowerBand", outRealLowerBand, guardOutLen);
      if( outRealUpperBand == inReal || outRealUpperBand == outRealMiddleBand || outRealUpperBand == outRealLowerBand || outRealMiddleBand == inReal || outRealMiddleBand == outRealLowerBand || outRealLowerBand == inReal ) {
         throw streamFailure("BBANDS openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return bbandsOpenAndFillInternal(inReal, 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
   }
