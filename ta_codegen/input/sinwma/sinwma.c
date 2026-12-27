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
   double sum, norm, midWeight, newest;
   int lookbackTotal, halfPeriod, midOffset, outIdx, i, j, oldest;

   /* Half of the symmetric kernel, the weight nearest the middle first. */
   CIRCBUF_PROLOG(weights,double,15);

   /* The bars before the current one, each stored twice, lookbackTotal apart:
    * from `oldest` on they are contiguous, oldest first.
    */
   CIRCBUF_PROLOG(window,double,58);

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A window of one bar has no pair. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   halfPeriod = optInTimePeriod / 2;
   CIRCBUF_INIT( weights, double, halfPeriod );
   CIRCBUF_INIT( window, double, 2*lookbackTotal );

   norm = 0.0;
   for( j = 0; j < halfPeriod; j++ )
   {
      weights[j] = sin( (double)(halfPeriod-j) * 3.14159265358979323846 / (double)(optInTimePeriod+1) );
      norm += weights[j];
   }
   norm = norm + norm;
   if( optInTimePeriod % 2 == 1 )
      norm += 1.0;
   for( j = 0; j < halfPeriod; j++ )
      weights[j] = weights[j] / norm;
   midWeight = 0.0;
   if( optInTimePeriod % 2 == 1 )
      midWeight = 1.0 / norm;

   /* The pairs go from the middle out: a stream then reads the bar it stored
    * last at the end of the sum, where the wait for that store costs nothing.
    * A window of one price outputs that price, which the rounded sum can miss
    * by a last digit; only a window that starts and ends on one price is
    * checked for it.
    */
   midOffset = lookbackTotal / 2;
   for( j = 0; j < lookbackTotal; j++ )
   {
      window[j] = inReal[startIdx - lookbackTotal + j];
      window[j + lookbackTotal] = inReal[startIdx - lookbackTotal + j];
   }

   oldest = 0;
   outIdx = 0;
   i = startIdx;
   while( i <= endIdx )
   {
      newest = inReal[i];
      sum = midWeight * window[oldest + midOffset];
      for( j = 0; j < halfPeriod-1; j++ )
         sum += weights[j] * (window[oldest + halfPeriod-1 - j] + window[oldest + midOffset+1 + j]);
      sum += weights[halfPeriod-1] * (window[oldest] + newest);
      if( window[oldest] == newest )
      {
         j = 1;
         while( j < lookbackTotal && window[oldest + j] == newest )
            j++;
         if( j == lookbackTotal )
            sum = newest;
      }

      window[oldest] = newest;
      window[oldest + lookbackTotal] = newest;
      oldest++;
      if( oldest >= lookbackTotal )
         oldest = 0;

      outReal[outIdx] = sum;
      outIdx++;
      i++;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(window);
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
   double sum, norm, midWeight, w0, w1, w2, w3;
   int lookbackTotal, halfPeriod, midOffset, nbBar, outIdx, i, j, w;
   int old0, old1, old2, old3, new0, new1, new2, new3;
   double sums[256];

   /* Half of the symmetric kernel, the weight nearest the middle first. */
   CIRCBUF_PROLOG(weights,double,15);

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A window of one bar has no pair. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   halfPeriod = optInTimePeriod / 2;
   midOffset = lookbackTotal - lookbackTotal / 2;
   CIRCBUF_INIT( weights, double, halfPeriod );

   norm = 0.0;
   for( j = 0; j < halfPeriod; j++ )
   {
      weights[j] = sin( (double)(halfPeriod-j) * 3.14159265358979323846 / (double)(optInTimePeriod+1) );
      norm += weights[j];
   }
   norm = norm + norm;
   if( optInTimePeriod % 2 == 1 )
      norm += 1.0;
   for( j = 0; j < halfPeriod; j++ )
      weights[j] = weights[j] / norm;
   midWeight = 0.0;
   if( optInTimePeriod % 2 == 1 )
      midWeight = 1.0 / norm;

   /* The base's sum, one block of bars at a time and four pairs per pass over
    * the block: the same operations in the same order for each bar, so the
    * same bits, with no bar waiting on another. outReal may alias inReal, so
    * the sums stay in their own array until every pair has been read; an
    * output is written behind every window still to be read.
    */
   outIdx = 0;
   i = startIdx;
   while( i <= endIdx )
   {
      nbBar = endIdx - i + 1;
      if( nbBar > 256 )
         nbBar = 256;
      for( j = 0; j < nbBar; j++ )
         sums[j] = midWeight * inReal[i - midOffset + j];

      w = 0;
      while( w + 4 <= halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 1 + w;
         old1 = old0 - 1;
         new1 = new0 + 1;
         old2 = old0 - 2;
         new2 = new0 + 2;
         old3 = old0 - 3;
         new3 = new0 + 3;
         w0 = weights[w];
         w1 = weights[w+1];
         w2 = weights[w+2];
         w3 = weights[w+3];
         for( j = 0; j < nbBar; j++ )
         {
            sum = sums[j];
            sum += w0 * (inReal[old0 + j] + inReal[new0 + j]);
            sum += w1 * (inReal[old1 + j] + inReal[new1 + j]);
            sum += w2 * (inReal[old2 + j] + inReal[new2 + j]);
            sum += w3 * (inReal[old3 + j] + inReal[new3 + j]);
            sums[j] = sum;
         }
         w += 4;
      }
      if( w + 3 == halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 1 + w;
         old1 = old0 - 1;
         new1 = new0 + 1;
         old2 = old0 - 2;
         new2 = new0 + 2;
         w0 = weights[w];
         w1 = weights[w + 1];
         w2 = weights[w + 2];
         for( j = 0; j < nbBar; j++ )
         {
            sum = sums[j];
            sum += w0 * (inReal[old0 + j] + inReal[new0 + j]);
            sum += w1 * (inReal[old1 + j] + inReal[new1 + j]);
            sum += w2 * (inReal[old2 + j] + inReal[new2 + j]);
            sums[j] = sum;
         }
      }
      else if( w + 2 == halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 1 + w;
         old1 = old0 - 1;
         new1 = new0 + 1;
         w0 = weights[w];
         w1 = weights[w + 1];
         for( j = 0; j < nbBar; j++ )
         {
            sum = sums[j];
            sum += w0 * (inReal[old0 + j] + inReal[new0 + j]);
            sum += w1 * (inReal[old1 + j] + inReal[new1 + j]);
            sums[j] = sum;
         }
      }
      else if( w + 1 == halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 1 + w;
         w0 = weights[w];
         for( j = 0; j < nbBar; j++ )
         {
            sum = sums[j];
            sum += w0 * (inReal[old0 + j] + inReal[new0 + j]);
            sums[j] = sum;
         }
      }

      /* A window of one price outputs that price, as in the base. Each holds
       * lookbackTotal pairs of equal neighbors, so looking at one pair in
       * every lookbackTotal finds them all.
       */
      for( w = i; w < i + nbBar; w += lookbackTotal )
      {
         if( inReal[w] == inReal[w - 1] )
         {
            old0 = w - 1;
            while( old0 > w - lookbackTotal && inReal[old0 - 1] == inReal[w] )
               old0--;
            new0 = w + 1;
            while( new0 < w + lookbackTotal && new0 < i + nbBar && inReal[new0] == inReal[w] )
               new0++;
            for( j = old0 + lookbackTotal; j < new0; j++ )
               sums[j - i] = inReal[j];
         }
      }

      for( j = 0; j < nbBar; j++ )
         outReal[outIdx + j] = sums[j];
      outIdx += nbBar;
      i += nbBar;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(weights);

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,GO} */
/* PRAGMA TA_ALT={BATCH,JAVA} */
TA_RetCode sinwma_ALT2(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sum, norm, midWeight, w0, w1, w2, w3, a0, a1, a2, a3, b0, b1, b2, b3;
   int lookbackTotal, halfPeriod, midOffset, nbBar, outIdx, i, j, w;
   int old0, new0;
   double sums[128];

   /* Half of the symmetric kernel, the weight nearest the middle first. */
   CIRCBUF_PROLOG(weights,double,15);

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A window of one bar has no pair. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   halfPeriod = optInTimePeriod / 2;
   midOffset = lookbackTotal - lookbackTotal / 2;
   CIRCBUF_INIT( weights, double, halfPeriod );

   norm = 0.0;
   for( j = 0; j < halfPeriod; j++ )
   {
      weights[j] = sin( (double)(halfPeriod-j) * 3.14159265358979323846 / (double)(optInTimePeriod+1) );
      norm += weights[j];
   }
   norm = norm + norm;
   if( optInTimePeriod % 2 == 1 )
      norm += 1.0;
   for( j = 0; j < halfPeriod; j++ )
      weights[j] = weights[j] / norm;
   midWeight = 0.0;
   if( optInTimePeriod % 2 == 1 )
      midWeight = 1.0 / norm;

   /* The first alternate for a compiler that does not vectorize it: each
    * price moves on from pair to pair and is read once per side and pass.
    */
   outIdx = 0;
   i = startIdx;
   while( i <= endIdx )
   {
      nbBar = endIdx - i + 1;
      if( nbBar > 128 )
         nbBar = 128;
      for( j = 0; j < nbBar; j++ )
         sums[j] = midWeight * inReal[i - midOffset + j];

      w = 0;
      while( w + 4 <= halfPeriod )
      {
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
         for( j = 0; j < nbBar; j++ )
         {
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
      if( w + 3 == halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 3 + w;
         w0 = weights[w];
         w1 = weights[w + 1];
         w2 = weights[w + 2];
         a1 = inReal[old0 - 1];
         a2 = inReal[old0 - 2];
         b0 = inReal[new0 - 2];
         b1 = inReal[new0 - 1];
         for( j = 0; j < nbBar; j++ )
         {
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
      }
      else if( w + 2 == halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 2 + w;
         w0 = weights[w];
         w1 = weights[w + 1];
         a1 = inReal[old0 - 1];
         b0 = inReal[new0 - 1];
         for( j = 0; j < nbBar; j++ )
         {
            a0 = inReal[old0 + j];
            b1 = inReal[new0 + j];
            sum = sums[j];
            sum += w0 * (a0 + b0);
            sum += w1 * (a1 + b1);
            sums[j] = sum;
            a1 = a0;
            b0 = b1;
         }
      }
      else if( w + 1 == halfPeriod )
      {
         old0 = i - lookbackTotal + halfPeriod - 1 - w;
         new0 = i - halfPeriod + 1 + w;
         w0 = weights[w];
         for( j = 0; j < nbBar; j++ )
         {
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
      for( w = i; w < i + nbBar; w += lookbackTotal )
      {
         if( inReal[w] == inReal[w - 1] )
         {
            old0 = w - 1;
            while( old0 > w - lookbackTotal && inReal[old0 - 1] == inReal[w] )
               old0--;
            new0 = w + 1;
            while( new0 < w + lookbackTotal && new0 < i + nbBar && inReal[new0] == inReal[w] )
               new0++;
            for( j = old0 + lookbackTotal; j < new0; j++ )
               sums[j - i] = inReal[j];
         }
      }

      for( j = 0; j < nbBar; j++ )
         outReal[outIdx + j] = sums[j];
      outIdx += nbBar;
      i += nbBar;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(weights);

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,CSHARP} */
/* PRAGMA TA_ALT={BATCH,TS} */
TA_RetCode sinwma_ALT3(int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double sum, norm, midWeight, wj, s0, s1, s2, s3, a0, a1, a2, a3, b0, b1, b2, b3;
   int lookbackTotal, halfPeriod, midOffset, outIdx, i, j, oldIdx, newIdx;

   /* Half of the symmetric kernel, the weight nearest the middle first. */
   CIRCBUF_PROLOG(weights,double,15);

   lookbackTotal = optInTimePeriod - 1;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* A window of one bar has no pair. */
   if( optInTimePeriod == 1 )
   {
      *outBegIdx    = startIdx;
      *outNBElement = endIdx-startIdx+1;
      i = startIdx;
      for( outIdx = 0; outIdx < *outNBElement; outIdx++ )
         outReal[outIdx] = inReal[i++];
      return TA_SUCCESS;
   }

   halfPeriod = optInTimePeriod / 2;
   midOffset = lookbackTotal - lookbackTotal / 2;
   CIRCBUF_INIT( weights, double, halfPeriod );

   norm = 0.0;
   for( j = 0; j < halfPeriod; j++ )
   {
      weights[j] = sin( (double)(halfPeriod-j) * 3.14159265358979323846 / (double)(optInTimePeriod+1) );
      norm += weights[j];
   }
   norm = norm + norm;
   if( optInTimePeriod % 2 == 1 )
      norm += 1.0;
   for( j = 0; j < halfPeriod; j++ )
      weights[j] = weights[j] / norm;
   midWeight = 0.0;
   if( optInTimePeriod % 2 == 1 )
      midWeight = 1.0 / norm;

   /* 4 bars per pass, each with its own accumulator summed in the same order
    * as the base: the same bits, with 4 independent add chains in flight
    * instead of one. Every window of a pass is read before any of its outputs
    * is written, and the next pass reads past them, so outReal may alias
    * inReal. A bar that starts and ends its window on one price goes alone.
    */
   outIdx = 0;
   i = startIdx;
   while( i <= endIdx )
   {
      oldIdx = i - lookbackTotal;
      if( i + 3 <= endIdx &&
         inReal[oldIdx] != inReal[i] && inReal[oldIdx + 1] != inReal[i + 1] &&
         inReal[oldIdx + 2] != inReal[i + 2] && inReal[oldIdx + 3] != inReal[i + 3] )
      {
         oldIdx += halfPeriod - 1;
         newIdx = i - halfPeriod + 1;
         s0 = midWeight * inReal[i - midOffset];
         s1 = midWeight * inReal[i - midOffset + 1];
         s2 = midWeight * inReal[i - midOffset + 2];
         s3 = midWeight * inReal[i - midOffset + 3];
         a1 = inReal[oldIdx + 1];
         a2 = inReal[oldIdx + 2];
         a3 = inReal[oldIdx + 3];
         b0 = inReal[newIdx];
         b1 = inReal[newIdx + 1];
         b2 = inReal[newIdx + 2];
         for( j = 0; j < halfPeriod; j++ )
         {
            wj = weights[j];
            a0 = inReal[oldIdx - j];
            b3 = inReal[newIdx + 3 + j];
            s0 += wj * (a0 + b0);
            s1 += wj * (a1 + b1);
            s2 += wj * (a2 + b2);
            s3 += wj * (a3 + b3);
            a3 = a2;
            a2 = a1;
            a1 = a0;
            b0 = b1;
            b1 = b2;
            b2 = b3;
         }
         outReal[outIdx] = s0;
         outReal[outIdx + 1] = s1;
         outReal[outIdx + 2] = s2;
         outReal[outIdx + 3] = s3;
         outIdx += 4;
         i += 4;
      }
      else
      {
         sum = midWeight * inReal[i - midOffset];
         newIdx = i - halfPeriod + 1;
         for( j = 0; j < halfPeriod; j++ )
            sum += weights[j] * (inReal[oldIdx + halfPeriod - 1 - j] + inReal[newIdx + j]);
         if( inReal[oldIdx] == inReal[i] )
         {
            j = oldIdx + 1;
            while( j < i && inReal[j] == inReal[i] )
               j++;
            if( j == i )
               sum = inReal[i];
         }
         outReal[outIdx] = sum;
         outIdx++;
         i++;
      }
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(weights);

   return TA_SUCCESS;
}
