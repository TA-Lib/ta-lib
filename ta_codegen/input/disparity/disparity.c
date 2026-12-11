/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  BK       Bharat Kaurav
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121126 BK,CC  First version (issue #698).
 */

int disparity_lookback(int optInTimePeriod, TA_MAType optInMAType)
{
   return ma_lookback( optInTimePeriod, optInMAType );
}

TA_RetCode disparity(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double *tempBuffer;
   TA_RetCode retCode;
   double x, average;
   int lookback;
   int windowed;
   int zeroRun;
   int i;

   if( ma_lookback( optInTimePeriod, optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* The average goes to scratch so outReal may alias inReal. */
   tempBuffer = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempBuffer )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   retCode = ma( startIdx, endIdx, inReal,
      optInTimePeriod, optInMAType,
      outBegIdx, outNBElement, tempBuffer );
   if( retCode != TA_SUCCESS )
   {
      free( tempBuffer );
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   lookback = ma_lookback( optInTimePeriod, optInMAType );

   /* The windowed types leave a rounding residue, not 0, over a window of
    * zero bars; zeroRun answers those bars with 0 as the spec does.
    */
   windowed = ( optInMAType == TA_MAType_SMA || optInMAType == TA_MAType_WMA ||
      optInMAType == TA_MAType_TRIMA || optInMAType == TA_MAType_HMA ) ? 1 : 0;
   zeroRun = 0;
   for( i = *outBegIdx - lookback; i < *outBegIdx; i++ )
      zeroRun = fabs(inReal[i]) <= 0.0 ? zeroRun + 1 : 0;

   for( i=0; i < *outNBElement; i++ )
   {
      x = inReal[*outBegIdx + i];
      average = tempBuffer[i];
      zeroRun = fabs(x) <= 0.0 ? zeroRun + 1 : 0;
      if( windowed != 0 && zeroRun > lookback )
      {
         zeroRun = lookback;
         outReal[i] = 0.0;
      }
      else if( average != 0.0 )
         outReal[i] = ((x - average) / average) * 100.0;
      else
         outReal[i] = 0.0;
   }

   free( tempBuffer );

   return TA_SUCCESS;
}
