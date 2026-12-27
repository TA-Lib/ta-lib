/* Sine Weighted Moving Average. The kernel and summation order follow
 * pandas-ta-classic 0.9.0. Window traversal adapted from TA_ALMA.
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
 */

int sinwma_lookback(int optInTimePeriod)
{
   return optInTimePeriod - 1;
}

TA_RetCode sinwma(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sum, norm;
   int lookbackTotal, outIdx, i, j, w;

   /* Filled once and read as a plain array. */
   CIRCBUF_PROLOG(weights,double,30);

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A dot product seeded with 0.0 would turn a -0.0 input into +0.0. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( weights, double, optInTimePeriod );

   /* Evaluate both halves independently before normalization. */
   norm = 0.0;
   for( j = 0; j < optInTimePeriod; j++ )
   {
      weights[j] = sin( (double)(j+1) * 3.14159265358979323846 / (double)(optInTimePeriod+1) );
      norm += weights[j];
   }
   for( j = 0; j < optInTimePeriod; j++ )
      weights[j] = weights[j] / norm;

   /* Weight 0 is the oldest bar. Each output is written after its window is
    * read, and the next window starts past it, so outReal may alias inReal.
    */
   outIdx = 0;
   i = startIdx;
   while( i <= endIdx )
   {
      sum = 0.0;
      w = 0;
      for( j = i - lookbackTotal; j <= i; j++ )
      {
         sum += weights[w] * inReal[j];
         w++;
      }
      outReal[outIdx] = sum;
      outIdx++;
      i++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(weights);

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} */
TA_RetCode sinwma_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sum, norm, wj, s0, s1, s2, s3;
   int lookbackTotal, outIdx, i, j, w, b;

   /* Filled once and read as a plain array. */
   CIRCBUF_PROLOG(weights,double,30);

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A dot product seeded with 0.0 would turn a -0.0 input into +0.0. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( weights, double, optInTimePeriod );

   /* Evaluate both halves independently before normalization. */
   norm = 0.0;
   for( j = 0; j < optInTimePeriod; j++ )
   {
      weights[j] = sin( (double)(j+1) * 3.14159265358979323846 / (double)(optInTimePeriod+1) );
      norm += weights[j];
   }
   for( j = 0; j < optInTimePeriod; j++ )
      weights[j] = weights[j] / norm;

   /* 4 bars per pass, each with its own accumulator summed in the same
    * order as the base: the same bits, with 4 independent add chains in
    * flight instead of one. Every window of a pass is read before any of its
    * outputs is written, and the next pass reads past them, so outReal may
    * alias inReal.
    */
   outIdx = 0;
   i = startIdx;
   while( i + 3 <= endIdx )
   {
      s0 = 0.0;
      s1 = 0.0;
      s2 = 0.0;
      s3 = 0.0;
      b = i - lookbackTotal;
      for( j = 0; j < optInTimePeriod; j++ )
      {
         wj = weights[j];
         s0 += wj * inReal[b];
         s1 += wj * inReal[b+1];
         s2 += wj * inReal[b+2];
         s3 += wj * inReal[b+3];
         b++;
      }
      outReal[outIdx] = s0;
      outReal[outIdx+1] = s1;
      outReal[outIdx+2] = s2;
      outReal[outIdx+3] = s3;
      outIdx += 4;
      i += 4;
   }

   while( i <= endIdx )
   {
      sum = 0.0;
      w = 0;
      for( j = i - lookbackTotal; j <= i; j++ )
      {
         sum += weights[w] * inReal[j];
         w++;
      }
      outReal[outIdx] = sum;
      outIdx++;
      i++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(weights);

   return TA_SUCCESS;
}
