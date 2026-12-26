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

int kc_lookback(int optInTimePeriod, int optInATRPeriod, double optInNbDev)
{
   int emaLookback;
   int atrLookback;

   (void)optInNbDev;

   /* A band value needs BOTH the centre line and the ATR at the same bar, so the
    * first valid output is the later of the two lookbacks. Each term is exactly
    * the lookback of the function it comes from and is never restated here, which
    * is what makes KC inherit TA_FUNC_UNST_EMA and TA_FUNC_UNST_ATR from its two
    * callees. Reporting the honest max keeps outBegIdx == lookback (issue #99),
    * which streaming's Open depends on.
    */
   emaLookback = ema_lookback( optInTimePeriod );
   atrLookback = atr_lookback( optInATRPeriod );
   return emaLookback > atrLookback ? emaLookback : atrLookback;
}

TA_RetCode kc(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int optInATRPeriod,
   double optInNbDev,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   TA_RetCode retCode;
   int i, j, nbElement, rangeStep;
   int lookbackTotal;
   int emaLookback;
   int tpStartIdx;
   int tempBegIdx, tempNbElement, atrBegIdx;
   double tempReal, middle, nbDev;
   double *tempTP;
   double *tempMid;
   double *tempATR;

   emaLookback = ema_lookback( optInTimePeriod );
   lookbackTotal = kc_lookback( optInTimePeriod, optInATRPeriod, optInNbDev );

   /* Nothing to produce: the range ends before the lookback. Return before
    * touching anything, so that a caller-supplied input which stops short of
    * endIdx is never read past its end.
    */
   if( lookbackTotal > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Each leg is the shipped function over this range, so nothing here
    * over-warms the shorter one: a caller who
    * wants the band converged sets TA_FUNC_UNST_ATR, exactly as they would when
    * calling TA_ATR directly. The typical price is a derived input, so it is
    * materialized only over the window the moving average reads.
    */
   /* The first-bar seed: the typical price starts on bar 0 so the moving
    * average seeds there, and is entered at startIdx itself.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      tpStartIdx = 0;
      emaLookback = startIdx;
   }
   else
   {
      tpStartIdx = startIdx - emaLookback;
   }

   tempTP = malloc((endIdx-tpStartIdx+1) * sizeof(double));
   if( !tempTP )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }
   tempATR = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempATR )
   {
      free( tempTP );
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = typprice( tpStartIdx, endIdx, inHigh, inLow, inClose,
      &tempBegIdx, &tempNbElement, tempTP );

   if( retCode != TA_SUCCESS )
   {
      free( tempTP );
      free( tempATR );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   retCode = atr( startIdx, endIdx, inHigh, inLow, inClose,
      optInATRPeriod,
      &atrBegIdx, &tempNbElement, tempATR );

   if( retCode != TA_SUCCESS )
   {
      free( tempTP );
      free( tempATR );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* The search below reads the close, so the average does not go into the output
    * that is it.
    */
   if( inClose == outRealMiddleBand )
      tempMid = tempTP;
   else
      tempMid = outRealMiddleBand;

   /* tempTP is bar-tpStartIdx relative, where startIdx is emaLookback under
    * either seed: the moving average's first output lands where the ATR's is.
    */
   retCode = ema( emaLookback, endIdx-tpStartIdx, tempTP,
      optInTimePeriod,
      outBegIdx, outNBElement, tempMid );

   if( (retCode != TA_SUCCESS) || (*outNBElement == 0) )
   {
      free( tempTP );
      free( tempATR );
      *outNBElement = 0;
      return retCode;
   }

   *outBegIdx = startIdx;

   /* Bands of no width, no range left and the average within rounding of the
    * close: the price has not moved, and the bands are on it (#762). An average
    * still catching up is not within rounding, and stays. The range fades by at
    * most half a bar from a period of 2 up, so one bar in 16 tells whether the
    * next 15 can be there.
    */
   rangeStep = ( optInATRPeriod > 1 ) ? 16 : 1;
   i = 0;
   while( i < *outNBElement )
   {
      if( tempATR[i] <= 1e-9*fabs(tempMid[i]) )
      {
         for( j=i; (j < *outNBElement) && (j < i+rangeStep || tempATR[j] <= 1e-14*fabs(tempMid[j])); j++ )
         {
            if( tempATR[j] <= 1e-14*fabs(tempMid[j]) )
            {
               middle = tempMid[j];
               tempReal = tempATR[j] * optInNbDev;
               if( middle + tempReal == middle - tempReal )
               {
                  if( fabs(middle-inClose[atrBegIdx+j]) <= 4e-12*fabs(inClose[atrBegIdx+j]) )
                  {
                     tempMid[j] = inClose[atrBegIdx+j];
                     tempATR[j] = 0.0;
                  }
               }
            }
         }
         i = j;
      }
      else
         i += rangeStep;
   }

   if( tempMid != outRealMiddleBand )
      memmove( outRealMiddleBand, tempMid, (*outNBElement) * sizeof(double) );

   /* Read once: RyuJIT otherwise reloads both from the stack on every bar. */
   nbElement = *outNBElement;
   nbDev = optInNbDev;
   for( i=0; i < nbElement; i++ )
   {
      middle = outRealMiddleBand[i];
      tempReal = tempATR[i] * nbDev;
      outRealUpperBand[i] = middle + tempReal;
      outRealLowerBand[i] = middle - tempReal;
   }

   free( tempTP );
   free( tempATR );

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} the base's two band passes do not stream */
TA_RetCode kc_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int optInATRPeriod,
   double optInNbDev,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[],
   double outRealMiddleBand[],
   double outRealLowerBand[])
{
   TA_RetCode retCode;
   int i;
   int lookbackTotal;
   int emaLookback;
   int tpStartIdx;
   int tempBegIdx, tempNbElement, atrBegIdx;
   double tempReal, middle;
   double *tempTP;
   double *tempATR;

   emaLookback = ema_lookback( optInTimePeriod );
   lookbackTotal = kc_lookback( optInTimePeriod, optInATRPeriod, optInNbDev );

   /* Nothing to produce: the range ends before the lookback. Return before
    * touching anything, so that a caller-supplied input which stops short of
    * endIdx is never read past its end.
    */
   if( lookbackTotal > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Each leg is the shipped function over this range, so nothing here
    * over-warms the shorter one: a caller who
    * wants the band converged sets TA_FUNC_UNST_ATR, exactly as they would when
    * calling TA_ATR directly. The typical price is a derived input, so it is
    * materialized only over the window the moving average reads.
    */
   /* The first-bar seed: the typical price starts on bar 0 so the moving
    * average seeds there, and is entered at startIdx itself.
    */
   if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
   {
      tpStartIdx = 0;
      emaLookback = startIdx;
   }
   else
   {
      tpStartIdx = startIdx - emaLookback;
   }

   tempTP = malloc((endIdx-tpStartIdx+1) * sizeof(double));
   if( !tempTP )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }
   tempATR = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempATR )
   {
      free( tempTP );
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = typprice( tpStartIdx, endIdx, inHigh, inLow, inClose,
      &tempBegIdx, &tempNbElement, tempTP );

   if( retCode != TA_SUCCESS )
   {
      free( tempTP );
      free( tempATR );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   retCode = atr( startIdx, endIdx, inHigh, inLow, inClose,
      optInATRPeriod,
      &atrBegIdx, &tempNbElement, tempATR );

   if( retCode != TA_SUCCESS )
   {
      free( tempTP );
      free( tempATR );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   /* tempTP is bar-tpStartIdx relative, where startIdx is emaLookback under
    * either seed: the moving average's first output lands where the ATR's is.
    */
   retCode = ema( emaLookback, endIdx-tpStartIdx, tempTP,
      optInTimePeriod,
      outBegIdx, outNBElement, outRealMiddleBand );

   if( (retCode != TA_SUCCESS) || (*outNBElement == 0) )
   {
      free( tempTP );
      free( tempATR );
      *outNBElement = 0;
      return retCode;
   }

   *outBegIdx = startIdx;

   for( i=0; i < *outNBElement; i++ )
   {
      middle = outRealMiddleBand[i];
      tempReal = tempATR[i] * optInNbDev;
      outRealUpperBand[i] = middle + tempReal;
      outRealLowerBand[i] = middle - tempReal;
   }

   /* The base's test, the width first: it costs a bar of a moving price least. */
   for( i=0; i < *outNBElement; i++ )
   {
      if( outRealUpperBand[i] == outRealLowerBand[i] )
      {
         if( tempATR[i] <= 1e-14*fabs(outRealMiddleBand[i]) )
         {
            if( fabs(outRealMiddleBand[i]-inClose[atrBegIdx+i]) <= 4e-12*fabs(inClose[atrBegIdx+i]) )
            {
               outRealUpperBand[i] = inClose[atrBegIdx+i];
               outRealMiddleBand[i] = inClose[atrBegIdx+i];
               outRealLowerBand[i] = inClose[atrBegIdx+i];
            }
         }
      }
   }

   free( tempTP );
   free( tempATR );

   return TA_SUCCESS;
}
