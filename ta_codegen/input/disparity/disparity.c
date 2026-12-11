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
 *  121126 MF,CC  Only an in-place call allocates. C batch alternate: a dead
 *                window zeroes its average, and the quotient is stored, then
 *                overwritten, so gcc vectorizes. Rust stream alternate: the
 *                first version's allocation.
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
   int isAllocated;
   int lookback;
   int windowed;
   int zeroRun;
   int beg, nb;
   int i;

   if( ma_lookback( optInTimePeriod, optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* In place, an average written to outReal would overwrite input the map
    * still reads; only then does it go to scratch.
    */
   isAllocated = 0;
   if( inReal == outReal )
   {
      isAllocated = 1;
      tempBuffer = malloc((endIdx-startIdx+1) * sizeof(double));
      if( !tempBuffer )
      {
         *outBegIdx = 0;
         *outNBElement = 0;
         return TA_ALLOC_ERR;
      }
   }
   else
   {
      tempBuffer = outReal;
   }

   retCode = ma( startIdx, endIdx, inReal,
      optInTimePeriod, optInMAType,
      outBegIdx, outNBElement, tempBuffer );
   if( retCode != TA_SUCCESS )
   {
      if( isAllocated ) { free( tempBuffer ); }
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   lookback = ma_lookback( optInTimePeriod, optInMAType );
   beg = *outBegIdx;
   nb = *outNBElement;

   /* The windowed types leave a rounding residue, not 0, over a window of
    * zero bars; zeroRun answers those bars with 0 as the spec does.
    */
   windowed = ( optInMAType == TA_MAType_SMA || optInMAType == TA_MAType_WMA ||
      optInMAType == TA_MAType_TRIMA || optInMAType == TA_MAType_HMA ) ? 1 : 0;
   zeroRun = 0;
   for( i = beg - lookback; i < beg; i++ )
      zeroRun = fabs(inReal[i]) <= 0.0 ? zeroRun + 1 : 0;

   for( i = 0; i < nb; i++ )
   {
      x = inReal[beg + i];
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

   if( isAllocated ) { free( tempBuffer ); }

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,C} gcc vectorizes a stored-then-overwritten quotient with no count carried across bars, never the base's map */
TA_RetCode disparity_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double *tempBuffer;
   TA_RetCode retCode;
   double average;
   int isAllocated;
   int lookback;
   int windowed;
   int zeroRun;
   int beg, nb;
   int i;

   if( ma_lookback( optInTimePeriod, optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* In place, an average written to outReal would overwrite input the map
    * still reads; only then does it go to scratch.
    */
   isAllocated = 0;
   if( inReal == outReal )
   {
      isAllocated = 1;
      tempBuffer = malloc((endIdx-startIdx+1) * sizeof(double));
      if( !tempBuffer )
      {
         *outBegIdx = 0;
         *outNBElement = 0;
         return TA_ALLOC_ERR;
      }
   }
   else
   {
      tempBuffer = outReal;
   }

   retCode = ma( startIdx, endIdx, inReal,
      optInTimePeriod, optInMAType,
      outBegIdx, outNBElement, tempBuffer );
   if( retCode != TA_SUCCESS )
   {
      if( isAllocated ) { free( tempBuffer ); }
      *outBegIdx = 0;
      *outNBElement = 0;
      return retCode;
   }

   lookback = ma_lookback( optInTimePeriod, optInMAType );
   beg = *outBegIdx;
   nb = *outNBElement;

   /* A dead window's average is set to 0, which the map answers with 0: the
    * base's answer, with the count moved out of the loop gcc vectorizes.
    */
   windowed = ( optInMAType == TA_MAType_SMA || optInMAType == TA_MAType_WMA ||
      optInMAType == TA_MAType_TRIMA || optInMAType == TA_MAType_HMA ) ? 1 : 0;
   if( windowed != 0 )
   {
      zeroRun = 0;
      for( i = beg - lookback; i < beg; i++ )
         zeroRun = fabs(inReal[i]) <= 0.0 ? zeroRun + 1 : 0;
      for( i = 0; i < nb; i++ )
      {
         zeroRun = fabs(inReal[beg + i]) <= 0.0 ? zeroRun + 1 : 0;
         if( zeroRun > lookback )
         {
            zeroRun = lookback;
            tempBuffer[i] = 0.0;
         }
      }
   }

   for( i = 0; i < nb; i++ )
   {
      average = tempBuffer[i];
      outReal[i] = ((inReal[beg + i] - average) / average) * 100.0;
      if( average == 0.0 )
         outReal[i] = 0.0;
   }

   if( isAllocated ) { free( tempBuffer ); }

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,RUST} Rust cannot alias outReal, so its stream fill would copy the caller's slice into the average; this one allocates it */
TA_RetCode disparity_ALT2(int startIdx, int endIdx,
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
