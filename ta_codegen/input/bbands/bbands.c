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
 *
 */

int bbands_lookback(int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, TA_MAType optInMAType)
{
   int maLookback;
   int stddevLookback;

   (void)optInNbDevUp;
   (void)optInNbDevDn;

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
   maLookback = ma_lookback( optInTimePeriod, optInMAType );
   stddevLookback = stddev_lookback( optInTimePeriod, 1.0 );
   return maLookback > stddevLookback ? maLookback : stddevLookback;
}

TA_RetCode bbands(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   double optInNbDevUp,
   double optInNbDevDn,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   TA_RetCode retCode;
   int i;
   int maBegIdx;
   int shiftIdx, firstIdx;
   int j, pairStep;
   double tempReal, tempReal2;
   double *tempBuffer1;
   double *tempBuffer2;

   if( optInMAType == TA_MAType_SMA )
   {
      /* SMA fast path: the middle band (SMA) and the standard deviation share one
       * pass over the window below. Bit-identical to the general MA + STDDEV path
       * (which the stream composes for every MA type).
       *
       * Identify TWO temporary buffers among the outputs so the calculation
       * needs no memory allocation; whenever possible make tempBuffer1 be the
       * middle band output, saving one copy operation.
       */
      if( inReal == outRealUpperBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealLowerBand;
      }
      else if( inReal == outRealLowerBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }
      else if( inReal == outRealMiddleBand )
      {
         tempBuffer1 = outRealLowerBand;
         tempBuffer2 = outRealUpperBand;
      }
      else
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }
      /* Check that the caller is not doing tricky things.
       * (like using the input buffer in two output!)
       */
      if( (tempBuffer1 == inReal) || (tempBuffer2 == inReal) )
         return TA_BAD_PARAM;

      /* One pass with two independent recurrences: the SMA running sum (maTotal,
       * mean -> tempBuffer1, bit-identical to TA_MA(SMA)) and the shifted-data
       * variance (-> tempBuffer2, bit-identical to TA_STDDEV/TA_VAR - see var.c).
       * The variance carries its own shift and reseed; the SMA sum is untouched by
       * it. tempBuffer1/2 never alias inReal (checked above). */
      {
         double maTotal, maTrailing, shift, varTotal1, varTotal2, meanValue1, variance, _invPeriod, _tempReal, _peakTotal2;
         double t0, t1, t2, t3;
         int _i, _j, _outIdx, _trailingIdx, _windowStart, _lookbackTotal, _barsSinceReseed;
         int _runEndIdx, _resumInterval;

         _lookbackTotal = optInTimePeriod - 1;
         if( startIdx < _lookbackTotal )
            startIdx = _lookbackTotal;

         if( startIdx > endIdx )
         {
            *outBegIdx = 0;
            *outNBElement = 0;
            return TA_SUCCESS;
         }

         _invPeriod = 1.0 / (double)optInTimePeriod;
         _trailingIdx = startIdx - _lookbackTotal;
         shift = inReal[_trailingIdx];

         maTotal = 0.0;
         maTrailing = 0.0;
         varTotal1 = 0.0;
         varTotal2 = 0.0;
         for( _j=_trailingIdx; _j < startIdx; _j++ )
         {
            maTotal += inReal[_j];
            _tempReal = inReal[_j] - shift;
            varTotal1 += _tempReal;
            _tempReal *= _tempReal;
            varTotal2 += _tempReal;
         }

         _i = startIdx;
         _outIdx = 0;
         _resumInterval = 4096;
         while( _resumInterval < 32 * optInTimePeriod )
            _resumInterval <<= 1;
         _runEndIdx = startIdx + _resumInterval - 1;
         _barsSinceReseed = 32 * optInTimePeriod;
         _peakTotal2 = varTotal2;
         while( _i <= endIdx )
         {
            if( _runEndIdx > endIdx )
               _runEndIdx = endIdx;
            do
            {
               maTotal += (inReal[_i] - maTrailing);
               _tempReal = inReal[_i] - shift;
               varTotal1 += _tempReal;
               _tempReal *= _tempReal;
               varTotal2 += _tempReal;
               _peakTotal2 = ( varTotal2 > _peakTotal2 ) ? varTotal2 : _peakTotal2;

               meanValue1 = varTotal1 * _invPeriod;
               variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
               tempBuffer1[_outIdx] = maTotal / optInTimePeriod;

               maTrailing = inReal[_trailingIdx];
               _tempReal = inReal[_trailingIdx] - shift;
               varTotal1 -= _tempReal;
               _tempReal *= _tempReal;
               varTotal2 -= _tempReal;
               _trailingIdx++;

               _barsSinceReseed--;
               if( variance < 0.000001 * ( _peakTotal2 * _invPeriod )
                  || _barsSinceReseed <= 0 )
               {
                  _barsSinceReseed = 32 * optInTimePeriod;
                  _windowStart = _i - _lookbackTotal;
                  _tempReal = 0.0;
                  for( _j=_windowStart; _j <= _i; _j++ )
                     _tempReal += inReal[_j];
                  shift = _tempReal * _invPeriod;
                  varTotal1 = 0.0;
                  varTotal2 = 0.0;
                  for( _j=_windowStart; _j <= _i; _j++ )
                  {
                     _tempReal = inReal[_j] - shift;
                     varTotal1 += _tempReal;
                     _tempReal *= _tempReal;
                     varTotal2 += _tempReal;
                  }
                  meanValue1 = varTotal1 * _invPeriod;
                  variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
                  if( variance < 0.000001 * ( varTotal2 * _invPeriod ) )
                  {
                     shift = inReal[_i];
                     varTotal1 = 0.0;
                     varTotal2 = 0.0;
                     for( _j=_windowStart; _j <= _i; _j++ )
                     {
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
                   * square root below can be unconditional. */
                  if( variance < 0.000000000001 * ( varTotal2 * _invPeriod ) )
                     variance = 0.0;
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
                * to buy the disagreement, and `!= 0.0` is what this is for. */
               if( variance != 0.0 )
                  tempBuffer2[_outIdx] = sqrt(variance);
               else
               {
                  /* Every bar of the window is this price. The running sum's
                   * mean is a rounding away from it, which would leave the
                   * price outside its own bands (#762). */
                  tempBuffer2[_outIdx] = 0.0;
                  tempBuffer1[_outIdx] = inReal[_i];
               }
               _outIdx++;
               _i++;
            } while( _i <= _runEndIdx );

            /* sma.c's re-sum of the previous window, in its order. */
            if( _i <= endIdx )
            {
               t0 = maTrailing;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               _j = _i - _lookbackTotal;
               while( _j + 3 < _i )
               {
                  t1 += inReal[_j];
                  t2 += inReal[_j + 1];
                  t3 += inReal[_j + 2];
                  t0 += inReal[_j + 3];
                  _j += 4;
               }
               if( _j < _i )
                  t1 += inReal[_j];
               if( _j + 1 < _i )
                  t2 += inReal[_j + 1];
               if( _j + 2 < _i )
                  t3 += inReal[_j + 2];
               for( _j = optInTimePeriod & 3; _j > 0; _j-- )
               {
                  _tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = _tempReal;
               }
               maTotal = (t0+t1)+(t2+t3);
               _runEndIdx = _i + _resumInterval - 1;
            }
         }

         *outNBElement = _outIdx;
         *outBegIdx = startIdx;
      }

      /* Copy the MA calculation into the middle band ouput, unless
       * the calculation was done into it already!
       */
      if( tempBuffer1 != outRealMiddleBand )
      {
         memcpy(outRealMiddleBand, tempBuffer1, (*outNBElement) * sizeof(double));
      }

      /* Now do a tight loop to calculate the upper/lower band at the same time.
       * Store the lower band first: Java's C2 leaves this loop scalar when the
       * upper band is stored last.
       */
      if( optInNbDevUp == optInNbDevDn )
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal  = tempBuffer2[i] * optInNbDevUp;
            tempReal2 = outRealMiddleBand[i];
            outRealLowerBand[i] = tempReal2 - tempReal;
            outRealUpperBand[i] = tempReal2 + tempReal;
         }
      }
      else
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal  = tempBuffer2[i];
            tempReal2 = outRealMiddleBand[i];
            outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
            outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
         }
      }

      return TA_SUCCESS;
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
   if( bbands_lookback( optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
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
   if( startIdx >= stddev_lookback( optInTimePeriod, 1.0 )
      || ma_lookback( optInTimePeriod, optInMAType ) >= stddev_lookback( optInTimePeriod, 1.0 ) )
   {
      if( inReal == outRealUpperBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealLowerBand;
      }
      else if( inReal == outRealMiddleBand )
      {
         tempBuffer1 = outRealLowerBand;
         tempBuffer2 = outRealUpperBand;
      }
      else
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }

      retCode = ma( startIdx, endIdx, inReal,
         optInTimePeriod, optInMAType,
         outBegIdx, outNBElement, tempBuffer1 );
      if( (retCode != TA_SUCCESS ) || (*outNBElement == 0) )
      {
         *outNBElement = 0;
         return retCode;
      }
      retCode = stddev( *outBegIdx, endIdx, inReal,
         optInTimePeriod, 1.0,
         outBegIdx, outNBElement, tempBuffer2 );
      if( retCode != TA_SUCCESS )
      {
         *outNBElement = 0;
         return retCode;
      }

      firstIdx = *outBegIdx;
      pairStep = optInTimePeriod-1;
      i = 0;
      while( i < *outNBElement )
      {
         if( inReal[firstIdx+i] == inReal[firstIdx+i-1] )
         {
            for( j=i; (j < *outNBElement) && (j < i+pairStep || tempBuffer2[j] <= 0.0); j++ )
            {
               if( tempBuffer2[j] <= 0.0 )
               {
                  if( fabs(tempBuffer1[j]-inReal[firstIdx+j]) <= 4e-12*fabs(inReal[firstIdx+j]) )
                     tempBuffer1[j] = inReal[firstIdx+j];
               }
            }
            i = j;
         }
         else
            i += pairStep;
      }

      if( tempBuffer1 != outRealMiddleBand )
         memmove( outRealMiddleBand, tempBuffer1, (*outNBElement) * sizeof(double) );
      if( tempBuffer2 != outRealUpperBand )
         memmove( outRealUpperBand, tempBuffer2, (*outNBElement) * sizeof(double) );

      if( optInNbDevUp == optInNbDevDn )
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal  = outRealUpperBand[i] * optInNbDevUp;
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = tempReal2 + tempReal;
            outRealLowerBand[i] = tempReal2 - tempReal;
         }
      }
      else
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal  = outRealUpperBand[i];
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
            outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
         }
      }
      return TA_SUCCESS;
   }

   /* The moving average begins earlier and has more values than the outputs
    * hold, so it alone gets a buffer.
    */
   if( inReal == outRealUpperBand )
      tempBuffer2 = outRealLowerBand;
   else
      tempBuffer2 = outRealUpperBand;

   tempBuffer1 = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempBuffer1 )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = ma( startIdx, endIdx, inReal,
      optInTimePeriod, optInMAType,
      outBegIdx, outNBElement, tempBuffer1 );

   if( (retCode != TA_SUCCESS ) || (*outNBElement == 0) )
   {
      *outNBElement = 0;
      free( tempBuffer1 );
      return retCode;
   }

   /* Remember where the moving average begins, to realign it below. */
   maBegIdx = *outBegIdx;

   retCode = stddev( *outBegIdx, endIdx, inReal,
      optInTimePeriod, 1.0,
      outBegIdx, outNBElement, tempBuffer2 );

   if( retCode != TA_SUCCESS )
   {
      *outNBElement = 0;
      free( tempBuffer1 );
      return retCode;
   }

   /* The standard deviation (lookback optInTimePeriod-1) clamps to a later
    * begIdx than the moving average did - as with TA_MAType_MAMA (constant
    * lookback 32) and optInTimePeriod >= 34 - so read the moving average from
    * that shift, pairing both at the same bar. The guarded subtraction keeps
    * shiftIdx non-negative even when the standard deviation produced no output
    * (an empty range leaves *outBegIdx at 0).
    */
   if( *outBegIdx > maBegIdx )
      shiftIdx = *outBegIdx - maBegIdx;
   else
      shiftIdx = 0;

   firstIdx = *outBegIdx;
   pairStep = optInTimePeriod-1;
   i = 0;
   while( i < *outNBElement )
   {
      if( inReal[firstIdx+i] == inReal[firstIdx+i-1] )
      {
         for( j=i; (j < *outNBElement) && (j < i+pairStep || tempBuffer2[j] <= 0.0); j++ )
         {
            if( tempBuffer2[j] <= 0.0 )
            {
               if( fabs(tempBuffer1[j+shiftIdx]-inReal[firstIdx+j]) <= 4e-12*fabs(inReal[firstIdx+j]) )
                  tempBuffer1[j+shiftIdx] = inReal[firstIdx+j];
            }
         }
         i = j;
      }
      else
         i += pairStep;
   }

   memmove( outRealMiddleBand, &tempBuffer1[shiftIdx], (*outNBElement) * sizeof(double) );
   if( tempBuffer2 != outRealUpperBand )
      memmove( outRealUpperBand, tempBuffer2, (*outNBElement) * sizeof(double) );

   if( optInNbDevUp == optInNbDevDn )
   {
      for( i=0; i < *outNBElement; i++ )
      {
         tempReal  = outRealUpperBand[i] * optInNbDevUp;
         tempReal2 = outRealMiddleBand[i];
         outRealUpperBand[i] = tempReal2 + tempReal;
         outRealLowerBand[i] = tempReal2 - tempReal;
      }
   }
   else
   {
      for( i=0; i < *outNBElement; i++ )
      {
         tempReal  = outRealUpperBand[i];
         tempReal2 = outRealMiddleBand[i];
         outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
         outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
      }
   }

   free( tempBuffer1 );

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,C} the divide and the root leave the loop-carried window; faster in C, Rust and C# only */
/* PRAGMA TA_ALT={BATCH,RUST} */
/* PRAGMA TA_ALT={BATCH,CSHARP} */
TA_RetCode bbands_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   double optInNbDevUp,
   double optInNbDevDn,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   TA_RetCode retCode;
   int i;
   int maBegIdx;
   int shiftIdx, firstIdx;
   int nbFlat, j, pairStep;
   double tempReal, tempReal2;
   double *tempBuffer1;
   double *tempBuffer2;

   if( optInMAType == TA_MAType_SMA )
   {
      /* SMA fast path: the middle band (SMA) and the standard deviation share one
       * pass over the window below. Bit-identical to the general MA + STDDEV path
       * (which the stream composes for every MA type).
       *
       * Identify TWO temporary buffers among the outputs so the calculation
       * needs no memory allocation.
       */
      if( inReal == outRealUpperBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealLowerBand;
      }
      else if( inReal == outRealLowerBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }
      else if( inReal == outRealMiddleBand )
      {
         tempBuffer1 = outRealLowerBand;
         tempBuffer2 = outRealUpperBand;
      }
      else
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }
      /* Check that the caller is not doing tricky things.
       * (like using the input buffer in two output!)
       */
      if( (tempBuffer1 == inReal) || (tempBuffer2 == inReal) )
         return TA_BAD_PARAM;

      /* One pass with two independent recurrences: the SMA running sum (maTotal
       * -> tempBuffer1; divided as TA_MA(SMA) divides it in the band pass) and the
       * shifted-data variance (-> tempBuffer2, bit-identical to TA_VAR - see var.c).
       * The variance carries its own shift and reseed; the SMA sum is untouched by
       * it. tempBuffer1/2 never alias inReal (checked above). */
      {
         double maTotal, maTrailing, shift, varTotal1, varTotal2, meanValue1, _meanValue2, variance, _invPeriod, _tempReal, _peakMeanValue2;
         double t0, t1, t2, t3;
         int _i, _j, _outIdx, _trailingIdx, _windowStart, _lookbackTotal, _barsSinceReseed;
         int _runEndIdx, _resumInterval;

         _lookbackTotal = optInTimePeriod - 1;
         if( startIdx < _lookbackTotal )
            startIdx = _lookbackTotal;

         if( startIdx > endIdx )
         {
            *outBegIdx = 0;
            *outNBElement = 0;
            return TA_SUCCESS;
         }

         _invPeriod = 1.0 / (double)optInTimePeriod;
         _trailingIdx = startIdx - _lookbackTotal;
         shift = inReal[_trailingIdx];

         maTotal = 0.0;
         maTrailing = 0.0;
         varTotal1 = 0.0;
         varTotal2 = 0.0;
         for( _j=_trailingIdx; _j < startIdx; _j++ )
         {
            maTotal += inReal[_j];
            _tempReal = inReal[_j] - shift;
            varTotal1 += _tempReal;
            _tempReal *= _tempReal;
            varTotal2 += _tempReal;
         }

         _i = startIdx;
         _outIdx = 0;
         _resumInterval = 4096;
         while( _resumInterval < 32 * optInTimePeriod )
            _resumInterval <<= 1;
         _runEndIdx = startIdx + _resumInterval - 1;
         _barsSinceReseed = 32 * optInTimePeriod;
         _peakMeanValue2 = varTotal2 * _invPeriod;
         /* Every window of one price passes here or through the rebuild below:
          * its variance is 0, which only a peak of 0 keeps out of the rebuild. */
         nbFlat = ( varTotal2 <= 0.0 ) ? 1 : 0;
         while( _i <= endIdx )
         {
            if( _runEndIdx > endIdx )
               _runEndIdx = endIdx;
            do
            {
               maTotal += (inReal[_i] - maTrailing);
               _tempReal = inReal[_i] - shift;
               varTotal1 += _tempReal;
               _tempReal *= _tempReal;
               varTotal2 += _tempReal;
               _meanValue2 = varTotal2 * _invPeriod;
               _peakMeanValue2 = ( _meanValue2 > _peakMeanValue2 ) ? _meanValue2 : _peakMeanValue2;

               meanValue1 = varTotal1 * _invPeriod;
               variance = _meanValue2 - meanValue1 * meanValue1;
               tempBuffer1[_outIdx] = maTotal;

               maTrailing = inReal[_trailingIdx];
               _tempReal = inReal[_trailingIdx] - shift;
               varTotal1 -= _tempReal;
               _tempReal *= _tempReal;
               varTotal2 -= _tempReal;
               _trailingIdx++;

               _barsSinceReseed--;
               if( variance < 0.000001 * _peakMeanValue2
                  || _barsSinceReseed <= 0 )
               {
                  _barsSinceReseed = 32 * optInTimePeriod;
                  _windowStart = _i - _lookbackTotal;
                  _tempReal = 0.0;
                  for( _j=_windowStart; _j <= _i; _j++ )
                     _tempReal += inReal[_j];
                  shift = _tempReal * _invPeriod;
                  varTotal1 = 0.0;
                  varTotal2 = 0.0;
                  for( _j=_windowStart; _j <= _i; _j++ )
                  {
                     _tempReal = inReal[_j] - shift;
                     varTotal1 += _tempReal;
                     _tempReal *= _tempReal;
                     varTotal2 += _tempReal;
                  }
                  meanValue1 = varTotal1 * _invPeriod;
                  variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
                  if( variance < 0.000001 * ( varTotal2 * _invPeriod ) )
                  {
                     shift = inReal[_i];
                     varTotal1 = 0.0;
                     varTotal2 = 0.0;
                     for( _j=_windowStart; _j <= _i; _j++ )
                     {
                        _tempReal = inReal[_j] - shift;
                        varTotal1 += _tempReal;
                        _tempReal *= _tempReal;
                        varTotal2 += _tempReal;
                     }
                     meanValue1 = varTotal1 * _invPeriod;
                     variance = varTotal2 * _invPeriod - meanValue1 * meanValue1;
                  }
                  _peakMeanValue2 = varTotal2 * _invPeriod;
                  /* The floor from var.c, verbatim: it owns the sign, so the
                   * band pass roots the variance with no sign test. */
                  if( variance < 0.000000000001 * ( varTotal2 * _invPeriod ) )
                     variance = 0.0;
                  if( variance <= 0.0 )
                     nbFlat = 1;
                  _tempReal = inReal[_windowStart] - shift;
                  varTotal1 -= _tempReal;
                  _tempReal *= _tempReal;
                  varTotal2 -= _tempReal;
               }

               tempBuffer2[_outIdx] = variance;
               _outIdx++;
               _i++;
            } while( _i <= _runEndIdx );

            /* sma.c's re-sum of the previous window, in its order. */
            if( _i <= endIdx )
            {
               t0 = maTrailing;
               t1 = 0.0;
               t2 = 0.0;
               t3 = 0.0;
               _j = _i - _lookbackTotal;
               while( _j + 3 < _i )
               {
                  t1 += inReal[_j];
                  t2 += inReal[_j + 1];
                  t3 += inReal[_j + 2];
                  t0 += inReal[_j + 3];
                  _j += 4;
               }
               if( _j < _i )
                  t1 += inReal[_j];
               if( _j + 1 < _i )
                  t2 += inReal[_j + 1];
               if( _j + 2 < _i )
                  t3 += inReal[_j + 2];
               for( _j = optInTimePeriod & 3; _j > 0; _j-- )
               {
                  _tempReal = t0;
                  t0 = t1;
                  t1 = t2;
                  t2 = t3;
                  t3 = _tempReal;
               }
               maTotal = (t0+t1)+(t2+t3);
               _runEndIdx = _i + _resumInterval - 1;
            }
         }

         *outNBElement = _outIdx;
         *outBegIdx = startIdx;
      }

      /* tempBuffer1 and tempBuffer2 may be any two of the outputs: each element
       * is read before any output at its index is written.
       * The select differs from a bare root only on a -0.0 variance, which it
       * returns as +0.0.
       */
      if( nbFlat > 0 )
      {
         /* A window of one price is its own average: the running sum's mean is
          * a rounding away, which would leave the price outside its bands
          * (#762). An equal pair of bars per step finds every such window.
          */
         for( i=0; i < *outNBElement; i++ )
            tempBuffer1[i] = tempBuffer1[i] / optInTimePeriod;

         pairStep = optInTimePeriod-1;
         i = 0;
         while( i < *outNBElement )
         {
            if( inReal[startIdx+i] == inReal[startIdx+i-1] )
            {
               for( j=i; (j < *outNBElement) && (j < i+pairStep || tempBuffer2[j] <= 0.0); j++ )
               {
                  if( tempBuffer2[j] <= 0.0 )
                     tempBuffer1[j] = inReal[startIdx+j];
               }
               i = j;
            }
            else
               i += pairStep;
         }

         if( optInNbDevUp == optInNbDevDn )
         {
            for( i=0; i < *outNBElement; i++ )
            {
               tempReal2 = tempBuffer1[i];
               tempReal  = tempBuffer2[i];
               tempReal  = ( tempReal != 0.0 ) ? sqrt(tempReal) : 0.0;
               tempReal  = tempReal * optInNbDevUp;
               outRealMiddleBand[i] = tempReal2;
               outRealUpperBand[i] = tempReal2 + tempReal;
               outRealLowerBand[i] = tempReal2 - tempReal;
            }
         }
         else
         {
            for( i=0; i < *outNBElement; i++ )
            {
               tempReal2 = tempBuffer1[i];
               tempReal  = tempBuffer2[i];
               tempReal  = ( tempReal != 0.0 ) ? sqrt(tempReal) : 0.0;
               outRealMiddleBand[i] = tempReal2;
               outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
               outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
            }
         }
      }
      else if( optInNbDevUp == optInNbDevDn )
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal2 = tempBuffer1[i] / optInTimePeriod;
            tempReal  = tempBuffer2[i];
            tempReal  = ( tempReal != 0.0 ) ? sqrt(tempReal) : 0.0;
            tempReal  = tempReal * optInNbDevUp;
            outRealMiddleBand[i] = tempReal2;
            outRealUpperBand[i] = tempReal2 + tempReal;
            outRealLowerBand[i] = tempReal2 - tempReal;
         }
      }
      else
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal2 = tempBuffer1[i] / optInTimePeriod;
            tempReal  = tempBuffer2[i];
            tempReal  = ( tempReal != 0.0 ) ? sqrt(tempReal) : 0.0;
            outRealMiddleBand[i] = tempReal2;
            outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
            outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
         }
      }

      return TA_SUCCESS;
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
   if( bbands_lookback( optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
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
   if( startIdx >= stddev_lookback( optInTimePeriod, 1.0 )
      || ma_lookback( optInTimePeriod, optInMAType ) >= stddev_lookback( optInTimePeriod, 1.0 ) )
   {
      if( inReal == outRealUpperBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealLowerBand;
      }
      else if( inReal == outRealMiddleBand )
      {
         tempBuffer1 = outRealLowerBand;
         tempBuffer2 = outRealUpperBand;
      }
      else
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }

      retCode = ma( startIdx, endIdx, inReal,
         optInTimePeriod, optInMAType,
         outBegIdx, outNBElement, tempBuffer1 );
      if( (retCode != TA_SUCCESS ) || (*outNBElement == 0) )
      {
         *outNBElement = 0;
         return retCode;
      }
      retCode = stddev( *outBegIdx, endIdx, inReal,
         optInTimePeriod, 1.0,
         outBegIdx, outNBElement, tempBuffer2 );
      if( retCode != TA_SUCCESS )
      {
         *outNBElement = 0;
         return retCode;
      }

      firstIdx = *outBegIdx;
      pairStep = optInTimePeriod-1;
      i = 0;
      while( i < *outNBElement )
      {
         if( inReal[firstIdx+i] == inReal[firstIdx+i-1] )
         {
            for( j=i; (j < *outNBElement) && (j < i+pairStep || tempBuffer2[j] <= 0.0); j++ )
            {
               if( tempBuffer2[j] <= 0.0 )
               {
                  if( fabs(tempBuffer1[j]-inReal[firstIdx+j]) <= 4e-12*fabs(inReal[firstIdx+j]) )
                     tempBuffer1[j] = inReal[firstIdx+j];
               }
            }
            i = j;
         }
         else
            i += pairStep;
      }

      if( tempBuffer1 != outRealMiddleBand )
         memmove( outRealMiddleBand, tempBuffer1, (*outNBElement) * sizeof(double) );
      if( tempBuffer2 != outRealUpperBand )
         memmove( outRealUpperBand, tempBuffer2, (*outNBElement) * sizeof(double) );

      if( optInNbDevUp == optInNbDevDn )
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal  = outRealUpperBand[i] * optInNbDevUp;
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = tempReal2 + tempReal;
            outRealLowerBand[i] = tempReal2 - tempReal;
         }
      }
      else
      {
         for( i=0; i < *outNBElement; i++ )
         {
            tempReal  = outRealUpperBand[i];
            tempReal2 = outRealMiddleBand[i];
            outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
            outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
         }
      }
      return TA_SUCCESS;
   }

   /* The moving average begins earlier and has more values than the outputs
    * hold, so it alone gets a buffer.
    */
   if( inReal == outRealUpperBand )
      tempBuffer2 = outRealLowerBand;
   else
      tempBuffer2 = outRealUpperBand;

   tempBuffer1 = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempBuffer1 )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = ma( startIdx, endIdx, inReal,
      optInTimePeriod, optInMAType,
      outBegIdx, outNBElement, tempBuffer1 );

   if( (retCode != TA_SUCCESS ) || (*outNBElement == 0) )
   {
      *outNBElement = 0;
      free( tempBuffer1 );
      return retCode;
   }

   /* Remember where the moving average begins, to realign it below. */
   maBegIdx = *outBegIdx;

   retCode = stddev( *outBegIdx, endIdx, inReal,
      optInTimePeriod, 1.0,
      outBegIdx, outNBElement, tempBuffer2 );

   if( retCode != TA_SUCCESS )
   {
      *outNBElement = 0;
      free( tempBuffer1 );
      return retCode;
   }

   /* The standard deviation (lookback optInTimePeriod-1) clamps to a later
    * begIdx than the moving average did - as with TA_MAType_MAMA (constant
    * lookback 32) and optInTimePeriod >= 34 - so read the moving average from
    * that shift, pairing both at the same bar. The guarded subtraction keeps
    * shiftIdx non-negative even when the standard deviation produced no output
    * (an empty range leaves *outBegIdx at 0).
    */
   if( *outBegIdx > maBegIdx )
      shiftIdx = *outBegIdx - maBegIdx;
   else
      shiftIdx = 0;

   firstIdx = *outBegIdx;
   pairStep = optInTimePeriod-1;
   i = 0;
   while( i < *outNBElement )
   {
      if( inReal[firstIdx+i] == inReal[firstIdx+i-1] )
      {
         for( j=i; (j < *outNBElement) && (j < i+pairStep || tempBuffer2[j] <= 0.0); j++ )
         {
            if( tempBuffer2[j] <= 0.0 )
            {
               if( fabs(tempBuffer1[j+shiftIdx]-inReal[firstIdx+j]) <= 4e-12*fabs(inReal[firstIdx+j]) )
                  tempBuffer1[j+shiftIdx] = inReal[firstIdx+j];
            }
         }
         i = j;
      }
      else
         i += pairStep;
   }

   memmove( outRealMiddleBand, &tempBuffer1[shiftIdx], (*outNBElement) * sizeof(double) );
   if( tempBuffer2 != outRealUpperBand )
      memmove( outRealUpperBand, tempBuffer2, (*outNBElement) * sizeof(double) );

   if( optInNbDevUp == optInNbDevDn )
   {
      for( i=0; i < *outNBElement; i++ )
      {
         tempReal  = outRealUpperBand[i] * optInNbDevUp;
         tempReal2 = outRealMiddleBand[i];
         outRealUpperBand[i] = tempReal2 + tempReal;
         outRealLowerBand[i] = tempReal2 - tempReal;
      }
   }
   else
   {
      for( i=0; i < *outNBElement; i++ )
      {
         tempReal  = outRealUpperBand[i];
         tempReal2 = outRealMiddleBand[i];
         outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
         outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
      }
   }

   free( tempBuffer1 );

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} the price from the bar, for a window of one price */
TA_RetCode bbands_ALT2(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   double optInNbDevUp,
   double optInNbDevDn,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   TA_RetCode retCode;
   int i, firstIdx, maBegIdx, maNbElement, offset, isSma;
   double tempReal, tempReal2;
   double *tempMA;

   if( bbands_lookback( optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   tempMA = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempMA )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = ma( startIdx, endIdx, inReal,
      optInTimePeriod, optInMAType,
      &maBegIdx, &maNbElement, tempMA );
   if( retCode != TA_SUCCESS )
   {
      free( tempMA );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   retCode = stddev( maBegIdx, endIdx, inReal,
      optInTimePeriod, 1.0,
      outBegIdx, outNBElement, outRealUpperBand );
   if( retCode != TA_SUCCESS )
   {
      free( tempMA );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   offset = maNbElement - *outNBElement;
   firstIdx = *outBegIdx;

   /* As the batch bodies: on a window of one price the band is the price. */
   isSma = ( optInMAType == TA_MAType_SMA ) ? 1 : 0;
   for( i=0; i < *outNBElement; i++ )
   {
      tempReal2 = tempMA[i+offset];
      if( outRealUpperBand[i] <= 0.0 )
      {
         if( isSma != 0 || fabs(tempReal2-inReal[firstIdx+i]) <= 4e-12*fabs(inReal[firstIdx+i]) )
            tempReal2 = inReal[firstIdx+i];
      }
      outRealMiddleBand[i] = tempReal2;
   }

   if( optInNbDevUp == optInNbDevDn )
   {
      for( i=0; i < *outNBElement; i++ )
      {
         tempReal  = outRealUpperBand[i] * optInNbDevUp;
         tempReal2 = outRealMiddleBand[i];
         outRealUpperBand[i] = tempReal2 + tempReal;
         outRealLowerBand[i] = tempReal2 - tempReal;
      }
   }
   else
   {
      for( i=0; i < *outNBElement; i++ )
      {
         tempReal  = outRealUpperBand[i];
         tempReal2 = outRealMiddleBand[i];
         outRealUpperBand[i] = tempReal2 + (tempReal * optInNbDevUp);
         outRealLowerBand[i] = tempReal2 - (tempReal * optInNbDevDn);
      }
   }

   free( tempMA );

   return TA_SUCCESS;
}
