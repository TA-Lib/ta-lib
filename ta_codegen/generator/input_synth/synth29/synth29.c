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
 *  122326 MF,CC  Creation (synthetic gate: four legs read back by
 *                parameters, in two buffers each written twice, #583).
 *
 * SYNTHETIC GATE FUNCTION - never shipped; see input_synth/README.md.
 * What this fixture covers, and what would silently reduce that coverage,
 * is in synth29.md: one copy, so there is one thing to keep true.
 */

int synth29_lookback(int optInJawPeriod, int optInJawShift,
   int optInTeethPeriod, int optInTeethShift,
   int optInLipsPeriod, int optInLipsShift)
{
   int backJaw, backTeethUpper, backTeethLower, backLips;
   int lookback, legLookback;

   backJaw = 0;
   backTeethUpper = 0;
   if( optInJawShift > optInTeethShift )
      backJaw = optInJawShift - optInTeethShift;
   else
      backTeethUpper = optInTeethShift - optInJawShift;

   backTeethLower = 0;
   backLips = 0;
   if( optInTeethShift > optInLipsShift )
      backTeethLower = optInTeethShift - optInLipsShift;
   else
      backLips = optInLipsShift - optInTeethShift;

   lookback = midpoint_lookback( optInJawPeriod ) + backJaw;

   legLookback = midpoint_lookback( optInTeethPeriod ) + backTeethUpper;
   if( legLookback > lookback )
      lookback = legLookback;

   legLookback = midpoint_lookback( optInTeethPeriod ) + backTeethLower;
   if( legLookback > lookback )
      lookback = legLookback;

   legLookback = midpoint_lookback( optInLipsPeriod ) + backLips;
   if( legLookback > lookback )
      lookback = legLookback;

   return lookback;
}

TA_RetCode synth29(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   int optInJawPeriod,
   int optInJawShift,
   int optInTeethPeriod,
   int optInTeethShift,
   int optInLipsPeriod,
   int optInLipsShift,
   int *outBegIdx, int *outNBElement,
   double outUpper[],
   double outLower[])
{
   TA_RetCode retCode;
   int i, nbElement, maxBack;
   int lookbackTotal;
   int mpStartIdx, localStart, localEnd;
   int backJaw, backTeethUpper, backTeethLower, backLips;
   int tempBegIdx, tempNbElement;
   double *tempMP;
   double *tempA;
   double *tempB;

   lookbackTotal = synth29_lookback( optInJawPeriod, optInJawShift,
      optInTeethPeriod, optInTeethShift,
      optInLipsPeriod, optInLipsShift );

   if( lookbackTotal > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   backJaw = 0;
   backTeethUpper = 0;
   if( optInJawShift > optInTeethShift )
      backJaw = optInJawShift - optInTeethShift;
   else
      backTeethUpper = optInTeethShift - optInJawShift;

   backTeethLower = 0;
   backLips = 0;
   if( optInTeethShift > optInLipsShift )
      backTeethLower = optInTeethShift - optInLipsShift;
   else
      backLips = optInLipsShift - optInTeethShift;

   maxBack = backJaw + backTeethUpper;
   if( backTeethLower + backLips > maxBack )
      maxBack = backTeethLower + backLips;

   mpStartIdx = startIdx - lookbackTotal;
   localStart = lookbackTotal;
   localEnd = endIdx - mpStartIdx;
   nbElement = endIdx - startIdx + 1;

   tempMP = malloc((endIdx-mpStartIdx+1) * sizeof(double));
   if( !tempMP )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }
   tempA = malloc((nbElement+maxBack) * sizeof(double));
   if( !tempA )
   {
      free( tempMP );
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }
   tempB = malloc((nbElement+maxBack) * sizeof(double));
   if( !tempB )
   {
      free( tempMP );
      free( tempA );
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = medprice( mpStartIdx, endIdx, inHigh, inLow,
      &tempBegIdx, &tempNbElement, tempMP );

   if( retCode != TA_SUCCESS )
   {
      free( tempMP );
      free( tempA );
      free( tempB );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   retCode = midpoint( localStart-backJaw, localEnd, tempMP,
      optInJawPeriod,
      &tempBegIdx, &tempNbElement, tempA );

   if( retCode != TA_SUCCESS )
   {
      free( tempMP );
      free( tempA );
      free( tempB );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   retCode = midpoint( localStart-backTeethUpper, localEnd, tempMP,
      optInTeethPeriod,
      &tempBegIdx, &tempNbElement, tempB );

   if( retCode != TA_SUCCESS )
   {
      free( tempMP );
      free( tempA );
      free( tempB );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   for( i=0; i < nbElement; i++ )
      outUpper[i] = fabs( tempA[i] - tempB[i] );

   retCode = midpoint( localStart-backTeethLower, localEnd, tempMP,
      optInTeethPeriod,
      &tempBegIdx, &tempNbElement, tempA );

   if( retCode != TA_SUCCESS )
   {
      free( tempMP );
      free( tempA );
      free( tempB );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   retCode = midpoint( localStart-backLips, localEnd, tempMP,
      optInLipsPeriod,
      &tempBegIdx, &tempNbElement, tempB );

   if( retCode != TA_SUCCESS )
   {
      free( tempMP );
      free( tempA );
      free( tempB );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   for( i=0; i < nbElement; i++ )
      outLower[i] = tempA[i] < tempB[i] ? tempA[i] - tempB[i] : tempB[i] - tempA[i];

   free( tempMP );
   free( tempA );
   free( tempB );

   *outBegIdx = startIdx;
   *outNBElement = nbElement;

   return TA_SUCCESS;
}
