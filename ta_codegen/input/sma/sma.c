/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  121426 MF,CC Fix #690. Faster: one add per bar; batch takes the divide
 *               off the loop with an exactly rounded quotient.
 *  121526 MF,CC Stream alternate reads the leaving value at its step (#690).
 *  121526 MF,CC Re-sum the window every 4096 outputs, doubled while under
 *               32 periods: the running total kept the rounding of values
 *               long gone.
 *
 */

int sma_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode sma(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double periodTotal;
   double trailingValue;
   double tempReal;
   double t0, t1, t2, t3;
   size_t i, j;
   size_t runEndIdx;
   size_t resumInterval;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = (size_t)(optInTimePeriod-1);

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* The running total below is not a bit copy of the input at period 1. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   resumInterval = 4096;
   while( resumInterval < 32 * (size_t)optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - lookbackTotal;
   i = trailingIdx;
   while( i <= startIdx ) {
      periodTotal += (double)(inReal[i]);
      i++;
   }

   /* Read each leaving value before the store: at outReal == inReal it can
    * be the same slot.
    */
   trailingValue = inReal[trailingIdx];
   trailingIdx++;
   outIdx = 0;
   outReal[outIdx] = periodTotal / (double)optInTimePeriod;
   outIdx++;
   runEndIdx = startIdx + resumInterval - 1;

   while( i <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;
      trailingIdx = i - lookbackTotal;
      while( i <= runEndIdx )
      {
         /* One parenthesised step: an add then a subtract on the total would
          * be two dependent operations per bar.
          */
         periodTotal += ((double)(inReal[i]) - trailingValue);
         i++;
         trailingValue = inReal[trailingIdx];
         trailingIdx++;
         outReal[outIdx] = periodTotal / (double)optInTimePeriod;
         outIdx++;
      }

      /* Every resumInterval outputs, re-sum the previous window and step
       * from it: the running total keeps the rounding of values long gone,
       * which grows the relative error when prices fall. The stream re-sums
       * on the same bars in the same order, so both give the same bits: keep
       * every body's re-sum identical. The oldest bar comes from
       * trailingValue, since at outReal == inReal its slot is overwritten.
       */
      if( i <= endIdx )
      {
         t0 = trailingValue;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - lookbackTotal;
         while( j + 3 < i )
         {
            t1 += (double)(inReal[j]);
            t2 += (double)(inReal[j + 1]);
            t3 += (double)(inReal[j + 2]);
            t0 += (double)(inReal[j + 3]);
            j += 4;
         }
         if( j < i )
            t1 += (double)(inReal[j]);
         if( j + 1 < i )
            t2 += (double)(inReal[j + 1]);
         if( j + 2 < i )
            t3 += (double)(inReal[j + 2]);
         for( j = (size_t)(optInTimePeriod & 3); j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         periodTotal = (t0+t1)+(t2+t3);
         runEndIdx = i + resumInterval - 1;
      }
   }

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,C} */
/* PRAGMA TA_ALT={BATCH,RUST} */
/* PRAGMA TA_ALT={BATCH,JAVA} */
/* PRAGMA TA_ALT={BATCH,CSHARP} */
TA_RetCode sma_ALT1(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double periodTotal;
   double trailingValue;
   double quotient;
   double remainder;
   double invPeriod;
   double negPeriod;
   double tempReal;
   double t0, t1, t2, t3;
   size_t i, j;
   size_t runEndIdx;
   size_t resumInterval;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = (size_t)(optInTimePeriod-1);

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* The running total below is not a bit copy of the input at period 1. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   /* A divide per bar caps the loop. quotient + remainder*invPeriod is the
    * correctly rounded periodTotal/optInTimePeriod for every finite nonzero
    * total, and the total is never -0.0: it starts at +0.0. TS and Go keep
    * the divide: TS's fma is software, and Go's tests the CPU at every call
    * (GOAMD64=v1) and spills the loop's state around its fallback.
    */
   invPeriod = 1.0 / (double)optInTimePeriod;
   negPeriod = -(double)optInTimePeriod;
   resumInterval = 4096;
   while( resumInterval < 32 * (size_t)optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - lookbackTotal;
   i = trailingIdx;
   while( i <= startIdx ) {
      periodTotal += (double)(inReal[i]);
      i++;
   }

   /* Read each leaving value before the store: at outReal == inReal it can
    * be the same slot.
    */
   trailingValue = inReal[trailingIdx];
   trailingIdx++;
   outIdx = 0;
   quotient = periodTotal*invPeriod;
   remainder = negPeriod*quotient + periodTotal;
   outReal[outIdx] = remainder*invPeriod + quotient;
   outIdx++;
   runEndIdx = startIdx + resumInterval - 1;

   while( i <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;
      trailingIdx = i - lookbackTotal;
      while( i <= runEndIdx )
      {
         /* One parenthesised step: an add then a subtract on the total would
          * be two dependent operations per bar.
          */
         periodTotal += ((double)(inReal[i]) - trailingValue);
         i++;
         trailingValue = inReal[trailingIdx];
         trailingIdx++;
         quotient = periodTotal*invPeriod;
         remainder = negPeriod*quotient + periodTotal;
         outReal[outIdx] = remainder*invPeriod + quotient;
         outIdx++;
      }

      /* Every resumInterval outputs, re-sum the previous window and step
       * from it: the running total keeps the rounding of values long gone,
       * which grows the relative error when prices fall. The stream re-sums
       * on the same bars in the same order, so both give the same bits: keep
       * every body's re-sum identical. The oldest bar comes from
       * trailingValue, since at outReal == inReal its slot is overwritten.
       */
      if( i <= endIdx )
      {
         t0 = trailingValue;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - lookbackTotal;
         while( j + 3 < i )
         {
            t1 += (double)(inReal[j]);
            t2 += (double)(inReal[j + 1]);
            t3 += (double)(inReal[j + 2]);
            t0 += (double)(inReal[j + 3]);
            j += 4;
         }
         if( j < i )
            t1 += (double)(inReal[j]);
         if( j + 1 < i )
            t2 += (double)(inReal[j + 1]);
         if( j + 2 < i )
            t3 += (double)(inReal[j + 2]);
         for( j = (size_t)(optInTimePeriod & 3); j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         periodTotal = (t0+t1)+(t2+t3);
         runEndIdx = i + resumInterval - 1;
      }
   }

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode sma_ALT2(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double periodTotal, sum, tempReal;
   double t0, t1, t2, t3;
   size_t i, j;
   int resumInterval, barsUntilResum;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;

   lookbackTotal = (size_t)(optInTimePeriod-1);

   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   resumInterval = 4096;
   while( resumInterval < 32 * optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - lookbackTotal;
   i = trailingIdx;
   while( i <= startIdx ) {
      periodTotal += (double)(inReal[i]);
      i++;
   }

   outIdx = 0;
   outReal[outIdx] = periodTotal / (double)optInTimePeriod;
   outIdx++;
   barsUntilResum = resumInterval;

   /* A stream never runs in place: read the leaving value at its step. The
    * re-sum reads only bars before i, which the ring of leaving values
    * already holds: a window that includes i costs the stream a second ring.
    */
   while( i <= endIdx )
   {
      barsUntilResum--;
      if( TA_UNLIKELY(barsUntilResum <= 0) )
      {
         barsUntilResum = resumInterval;
         t0 = 0.0;
         t1 = 0.0;
         t2 = 0.0;
         t3 = (double)(inReal[trailingIdx]);
         for( j = i - (size_t)(optInTimePeriod-1); j < i; j++ ) {
            tempReal = t0 + (double)(inReal[j]);
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         periodTotal = (t0+t1)+(t2+t3);
      }
      sum = periodTotal + ((double)(inReal[i]) - (double)(inReal[trailingIdx]));
      periodTotal = sum;
      i++;
      trailingIdx++;
      outReal[outIdx] = sum / (double)optInTimePeriod;
      outIdx++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,WASM} Without fma the reciprocal cannot be corrected to the divided quotient */
TA_RetCode sma_ALT3(int startIdx, int endIdx,
   const double *inReal,
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double *outReal)
{
   double periodTotal;
   double trailingValue;
   double tempReal;
   double t0, t1, t2, t3;
   size_t i, j;
   size_t runEndIdx;
   size_t resumInterval;
   size_t blockEndIdx;
   size_t outIdx;
   size_t trailingIdx;
   size_t lookbackTotal;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = (size_t)(optInTimePeriod-1);

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal ) {
      startIdx = lookbackTotal;
   }

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* The running total below is not a bit copy of the input at period 1. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   resumInterval = 4096;
   while( resumInterval < 32 * (size_t)optInTimePeriod )
      resumInterval <<= 1;
   periodTotal = 0.0;
   trailingIdx = startIdx - lookbackTotal;
   i = trailingIdx;
   while( i <= startIdx ) {
      periodTotal += (double)(inReal[i]);
      i++;
   }

   /* Read each leaving value before the store: at outReal == inReal it can
    * be the same slot.
    */
   trailingValue = inReal[trailingIdx];
   trailingIdx++;
   outIdx = 0;
   outReal[outIdx] = periodTotal / (double)optInTimePeriod;
   outIdx++;
   runEndIdx = startIdx + resumInterval - 1;

   while( i <= endIdx )
   {
      if( runEndIdx > endIdx )
         runEndIdx = endIdx;
      trailingIdx = i - lookbackTotal;
      while( i <= runEndIdx )
      {
         /* The divides in a loop of their own run as vectors. */
         blockEndIdx = i + 255;
         if( blockEndIdx > runEndIdx )
            blockEndIdx = runEndIdx;
         j = outIdx;
         while( i <= blockEndIdx )
         {
            periodTotal += ((double)(inReal[i]) - trailingValue);
            i++;
            trailingValue = inReal[trailingIdx];
            trailingIdx++;
            outReal[outIdx] = periodTotal;
            outIdx++;
         }
         while( j < outIdx )
         {
            outReal[j] = outReal[j] / (double)optInTimePeriod;
            j++;
         }
      }

      /* Every resumInterval outputs, re-sum the previous window and step
       * from it: the running total keeps the rounding of values long gone,
       * which grows the relative error when prices fall. The stream re-sums
       * on the same bars in the same order, so both give the same bits: keep
       * every body's re-sum identical. The oldest bar comes from
       * trailingValue, since at outReal == inReal its slot is overwritten.
       */
      if( i <= endIdx )
      {
         t0 = trailingValue;
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = i - lookbackTotal;
         while( j + 3 < i )
         {
            t1 += (double)(inReal[j]);
            t2 += (double)(inReal[j + 1]);
            t3 += (double)(inReal[j + 2]);
            t0 += (double)(inReal[j + 3]);
            j += 4;
         }
         if( j < i )
            t1 += (double)(inReal[j]);
         if( j + 1 < i )
            t2 += (double)(inReal[j + 1]);
         if( j + 2 < i )
            t3 += (double)(inReal[j + 2]);
         for( j = (size_t)(optInTimePeriod & 3); j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         periodTotal = (t0+t1)+(t2+t3);
         runEndIdx = i + resumInterval - 1;
      }
   }

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   return TA_SUCCESS;
}
