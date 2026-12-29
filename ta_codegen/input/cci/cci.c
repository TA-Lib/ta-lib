/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AF       Alexander Trufanov (github @trufanov-nok)
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  031202 MF     Template creation.
 *  052603 MF     Port to managed C++. Change to use CIRCBUF macros.
 *  061704 MF     Lower limit for period to 2, and correct algorithm
 *                to avoid cummulative error when value are close to
 *                the floating point epsilon.
 *  070626 AF,CC  Guard the final division with TA_IS_ZERO instead of an exact
 *                "!= 0.0" check: identical prices over the period leave
 *                sub-epsilon residue that the exact check divided into a
 *                spurious value (issue #7 / SF bug #107). Now returns 0.0.
 *  082326 MF,CC  Fix #253. Scale that flatness test to the window's own price
 *                level: the fixed band zeroed the whole output for any
 *                instrument quoted small enough to fall under it.
 *  090626 MF,CC  Fix #395. Test the divisor itself, not just the deviation it
 *                scales: `0.015*tempReal2` underflows to 0.0 on a denormal
 *                price the deviation's own band still calls "not flat", and
 *                the division returned +/-Inf under TA_SUCCESS.
 *  092826 MF,CC  Sum the window around the slot just stored, taking it from
 *                lastValue: a wide load over that slot waited for the store
 *                (#455). Same order, same values.
 *  102626 MF,CC  The window average is a running sum, rebuilt every period
 *                and whenever it falls well below its peak or an
 *                identical-price window holds a changed sum (#560).
 *  120126 MF,CC  A non-finite sum is rebuilt at once, so a NaN or Inf bar spoils
 *                no output after it leaves the window (#632).
 *  122026 MF,CC  Fix #747. An identical-price window's sum is its price times the
 *                period: a plain sum's residue grew with the period and passed
 *                the flatness band from a period of about 360.
 *  122126 MF,CC  A window where no typical price moved by more than rounding
 *                from the one before is 0: prices equal on paper but an ulp
 *                apart left a residue above the band at long periods.
 *  122926 MF,CC  #780 C and Rust batch sum the deviations of four bars a pass.
 *                Bit-identical.
 */

int cci_lookback(int optInTimePeriod)
{
   return (optInTimePeriod-1);
}

TA_RetCode cci(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double tempReal, tempReal2, tempReal3, theAverage, lastValue;
   double periodTotal, periodPeak, prevValue, periodReal;
   int i, j, k, m, outIdx, lookbackTotal, flatRun;

   /* This ptr will points on a circular buffer of
    * at least "optInTimePeriod" element.
    */
   CIRCBUF_PROLOG(circBuffer,double,30);

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = (optInTimePeriod-1);
   periodReal = optInTimePeriod;

   /* Move up the start index if there is not
    * enough initial data.
    */
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   /* Make sure there is still something to evaluate. */
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   /* Allocate a circular buffer equal to the requested
    * period.
    */
   CIRCBUF_INIT( circBuffer, double, optInTimePeriod );

   /* Do the MA calculation using tight loops. */

   /* Add-up the initial period, except for the last value.
    * Fill up the circular buffer at the same time.
    */
   i=startIdx-lookbackTotal;
   if( optInTimePeriod > 1 )
   {
      while( i < startIdx )
      {
         circBuffer[circBuffer_Idx] = (inHigh[i]+inLow[i]+inClose[i])/3;
         i++;
         CIRCBUF_NEXT(circBuffer);
      }
   }

   /* The run of bars equal to the one before them, ending on the last bar
    * filled above.
    */
   prevValue = (inHigh[startIdx-1]+inLow[startIdx-1]+inClose[startIdx-1])/3;
   flatRun = 0;
   k = startIdx-1;
   while( k > startIdx-lookbackTotal
      && (inHigh[k-1]+inLow[k-1]+inClose[k-1])/3 == prevValue )
   {
      flatRun++;
      k--;
   }

   /* Proceed with the calculation for the requested range.
    * Note that this algorithm allows the inReal and
    * outReal to be the same buffer.
    */
   outIdx = 0;
   periodTotal = 0.0;
   periodPeak = 0.0;
   do
   {
      lastValue = (inHigh[i]+inLow[i]+inClose[i])/3;
      if( lastValue == prevValue )
      {
         if( flatRun < optInTimePeriod )
            flatRun++;
      }
      else
         flatRun = 0;

      /* A running sum carries the rounding of every bar it took and gave
       * back, at the scale of the sum when it did. The full pass on the bar
       * that stores into the last slot, and whenever the sum falls below 2/3
       * of the largest it held since the last pass, keeps that rounding at the
       * scale of the current window. An identical-price window's sum is its
       * price times the period instead: the residue of a plain sum of N equal
       * prices grows with N, and from about N = 360 the flatness band applied
       * to the deviation below no longer absorbs it. That sum takes the price of
       * the bar before, equal on a flat bar, so the average does not wait on
       * this bar's price.
       * Keep the peak test negated: a NaN sum must take the full pass too.
       */
      if( circBuffer_Idx != optInTimePeriod-1 && lastValue != circBuffer[circBuffer_Idx] )
         periodTotal += lastValue - circBuffer[circBuffer_Idx];
      circBuffer[circBuffer_Idx] = lastValue;
      tempReal = fabs(periodTotal);
      periodPeak = ( tempReal > periodPeak ) ? tempReal : periodPeak;
      if( flatRun >= optInTimePeriod-1 )
      {
         periodTotal = prevValue*periodReal;
         periodPeak = fabs(periodTotal);
         theAverage = periodTotal / periodReal;
      }
      else if( circBuffer_Idx == optInTimePeriod-1 || !(periodPeak <= 1.5*tempReal) )
      {
         tempReal = 0;
         for( j=0; j < circBuffer_Idx; j++ )
            tempReal += circBuffer[j];
         tempReal += lastValue;
         for( j=circBuffer_Idx+1; j < optInTimePeriod; j++ )
            tempReal += circBuffer[j];
         periodTotal = tempReal;
         periodPeak = fabs(tempReal);
         theAverage = tempReal / periodReal;
      }
      else
         theAverage = periodTotal / periodReal;
      prevValue = lastValue;

      /* Do the summation of the ABS(TypePrice-average)
       * for the whole period, then its mean.
       */
      tempReal2 = 0;
      for( j=0; j < circBuffer_Idx; j++ )
         tempReal2 += fabs(circBuffer[j]-theAverage);
      tempReal2 += fabs(lastValue-theAverage);
      for( j=circBuffer_Idx+1; j < optInTimePeriod; j++ )
         tempReal2 += fabs(circBuffer[j]-theAverage);
      tempReal2 /= periodReal;

      /* And finally, the CCI... */
      tempReal = lastValue-theAverage;

      /* The third test is the divisor itself, and it is not implied by the
       * second: the deviation's band is RELATIVE and the product's underflow is
       * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
       * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
       * flatness question is already answered above, and this one is only
       * asking whether the value the division uses exists.
       *
       * The first two tests are relative to the window's own price level (#253).
       * They ask "is this window flat?", and flatness is a property of the
       * prices relative to each other -- but a deviation carries the quote
       * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
       * every window of an instrument quoted below it and zeroed the whole
       * output. The band is still wide enough (~90 ulp of the average) to
       * absorb the sub-epsilon residue an identical-price window leaves in the
       * average, which is what it was widened for in the first place (#7).
       * That residue grows with the period and the band does not, so a window
       * of bars within the band of each other is answered by the scan below.
       */
      tempReal3 = fabs(theAverage);

      /* Test this bar's own deviation first: on a flat window it settles the
       * output without waiting on the mean deviation.
       * The gate on the mean deviation must hold that of every window whose
       * bars are each within the band of the one before, or such a window
       * keeps its residue as its value. Keep it wider than the band: a window
       * inside the band but above the gate would divide instead of returning 0.
       */
      if( !TA_IS_ZERO_SCALED(tempReal, tempReal3) )
      {
         k = 1;
         if( tempReal2 <= 2e-14*periodReal*tempReal3 )
         {
            k = 0;
            if( !TA_IS_ZERO_SCALED(tempReal2, tempReal3) )
            {
               for( m=1; m < optInTimePeriod; m++ )
               {
                  if( m != circBuffer_Idx+1
                     && !TA_IS_ZERO_SCALED(circBuffer[m]-circBuffer[m-1], fabs(circBuffer[m])) )
                  k++;
               }
               if( circBuffer_Idx+1 != optInTimePeriod
                  && !TA_IS_ZERO_SCALED(circBuffer[0]-circBuffer[optInTimePeriod-1], fabs(circBuffer[0])) )
               k++;
            }
         }
         if( k != 0 && 0.015*tempReal2 != 0.0 )
            outReal[outIdx++] = tempReal/(0.015*tempReal2);
         else
            outReal[outIdx++] = 0.0;
      }
      else
         outReal[outIdx++] = 0.0;

      /* Move forward the circular buffer indexes. */
      CIRCBUF_NEXT(circBuffer);

      i++;
   } while( i <= endIdx );

   /* All done. Indicate the output limits and return. */
   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   /* Free the circular buffer if it was dynamically allocated. */
   CIRCBUF_DESTROY(circBuffer);

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,C} four bars a pass, each summing the ring in the base's order: the same bits */
/* PRAGMA TA_ALT={BATCH,RUST} */
TA_RetCode cci_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double tempReal, tempReal2, tempReal3, theAverage, lastValue, v;
   double periodTotal, periodPeak, prevValue, periodReal;
   double a0, a1, a2, a3, s0, s1, s2, s3, old1, old2, old3, new0, new1, new2, new3;
   int i, j, k, m, q, bars, slot, outIdx, lookbackTotal, flatRun;

   CIRCBUF_PROLOG(circBuffer,double,30);

   /* The pass as columns of 4, so that each divide is a vector: the typical
    * prices, their averages, the mean deviations, the outputs.
    */
   CIRCBUF_PROLOG(work,double,16);

   lookbackTotal = (optInTimePeriod-1);
   periodReal = optInTimePeriod;

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT( circBuffer, double, optInTimePeriod );
   CIRCBUF_INIT( work, double, 16 );

   i = startIdx-lookbackTotal;
   slot = 0;
   while( i < startIdx )
   {
      circBuffer[slot] = (inHigh[i]+inLow[i]+inClose[i])/3;
      i++;
      slot++;
   }

   prevValue = (inHigh[startIdx-1]+inLow[startIdx-1]+inClose[startIdx-1])/3;
   flatRun = 0;
   k = startIdx-1;
   while( k > startIdx-lookbackTotal
      && (inHigh[k-1]+inLow[k-1]+inClose[k-1])/3 == prevValue )
   {
      flatRun++;
      k--;
   }

   outIdx = 0;
   periodTotal = 0.0;
   periodPeak = 0.0;
   a0 = 0.0;
   a1 = 0.0;
   a2 = 0.0;
   a3 = 0.0;
   old1 = 0.0;
   old2 = 0.0;
   old3 = 0.0;
   while( i <= endIdx )
   {
      /* The four slots of a pass must be adjacent: single bars up to the wrap. */
      bars = 1;
      if( slot+3 < optInTimePeriod && i+3 <= endIdx )
      {
         bars = 4;
         work[0] = (inHigh[i]+inLow[i]+inClose[i])/3;
         work[1] = (inHigh[i+1]+inLow[i+1]+inClose[i+1])/3;
         work[2] = (inHigh[i+2]+inLow[i+2]+inClose[i+2])/3;
         work[3] = (inHigh[i+3]+inLow[i+3]+inClose[i+3])/3;
      }
      else
         work[0] = (inHigh[i]+inLow[i]+inClose[i])/3;

      /* The averages, one bar after the other. Each bar's leaving value is
       * kept: the bars before it in this pass still sum it.
       */
      for( q=0; q < bars; q++ )
      {
         lastValue = work[q];
         if( lastValue == prevValue )
         {
            if( flatRun < optInTimePeriod )
               flatRun++;
         }
         else
            flatRun = 0;

         old1 = old2;
         old2 = old3;
         old3 = circBuffer[slot+q];
         if( slot+q != optInTimePeriod-1 && lastValue != old3 )
            periodTotal += lastValue - old3;
         circBuffer[slot+q] = lastValue;
         tempReal = fabs(periodTotal);
         periodPeak = ( tempReal > periodPeak ) ? tempReal : periodPeak;
         if( flatRun >= optInTimePeriod-1 )
         {
            periodTotal = prevValue*periodReal;
            periodPeak = fabs(periodTotal);
         }
         else if( slot+q == optInTimePeriod-1 || !(periodPeak <= 1.5*tempReal) )
         {
            tempReal = 0;
            for( j=0; j < optInTimePeriod; j++ )
               tempReal += circBuffer[j];
            periodTotal = tempReal;
            periodPeak = fabs(tempReal);
         }
         a0 = a1;
         a1 = a2;
         a2 = a3;
         a3 = periodTotal;
         prevValue = lastValue;
      }

      if( bars == 4 )
      {
         work[4] = a0/periodReal;
         work[5] = a1/periodReal;
         work[6] = a2/periodReal;
         work[7] = a3/periodReal;
         a0 = work[4];
         a1 = work[5];
         a2 = work[6];
         a3 = work[7];
         s0 = 0;
         s1 = 0;
         s2 = 0;
         s3 = 0;
         for( j=0; j < slot; j++ )
         {
            v = circBuffer[j];
            s0 += fabs(v-a0);
            s1 += fabs(v-a1);
            s2 += fabs(v-a2);
            s3 += fabs(v-a3);
         }
         new0 = work[0];
         new1 = work[1];
         new2 = work[2];
         new3 = work[3];
         s0 += fabs(new0-a0);
         s1 += fabs(new0-a1);
         s2 += fabs(new0-a2);
         s3 += fabs(new0-a3);
         s0 += fabs(old1-a0);
         s1 += fabs(new1-a1);
         s2 += fabs(new1-a2);
         s3 += fabs(new1-a3);
         s0 += fabs(old2-a0);
         s1 += fabs(old2-a1);
         s2 += fabs(new2-a2);
         s3 += fabs(new2-a3);
         s0 += fabs(old3-a0);
         s1 += fabs(old3-a1);
         s2 += fabs(old3-a2);
         s3 += fabs(new3-a3);
         for( j=slot+4; j < optInTimePeriod; j++ )
         {
            v = circBuffer[j];
            s0 += fabs(v-a0);
            s1 += fabs(v-a1);
            s2 += fabs(v-a2);
            s3 += fabs(v-a3);
         }
         work[8] = s0/periodReal;
         work[9] = s1/periodReal;
         work[10] = s2/periodReal;
         work[11] = s3/periodReal;
         work[12] = (work[0]-work[4])/(0.015*work[8]);
         work[13] = (work[1]-work[5])/(0.015*work[9]);
         work[14] = (work[2]-work[6])/(0.015*work[10]);
         work[15] = (work[3]-work[7])/(0.015*work[11]);
      }
      else
      {
         a0 = a3/periodReal;
         s0 = 0;
         for( j=0; j < optInTimePeriod; j++ )
            s0 += fabs(circBuffer[j]-a0);
         work[4] = a0;
         work[8] = s0/periodReal;
         work[12] = (work[0]-a0)/(0.015*work[8]);
      }

      for( q=0; q < bars; q++ )
      {
         theAverage = work[4+q];
         tempReal2 = work[8+q];

         /* The base explains these tests. */
         tempReal = work[q]-theAverage;
         tempReal3 = fabs(theAverage);
         if( !TA_IS_ZERO_SCALED(tempReal, tempReal3) )
         {
            k = 1;
            if( tempReal2 <= 2e-14*periodReal*tempReal3 )
            {
               k = 0;
               if( !TA_IS_ZERO_SCALED(tempReal2, tempReal3) )
               {
                  /* From the bars: the ring already holds later ones. */
                  v = (inHigh[i-lookbackTotal]+inLow[i-lookbackTotal]+inClose[i-lookbackTotal])/3;
                  for( m=i-lookbackTotal+1; m <= i; m++ )
                  {
                     lastValue = (inHigh[m]+inLow[m]+inClose[m])/3;
                     if( !TA_IS_ZERO_SCALED(lastValue-v, fabs(lastValue)) )
                        k++;
                     v = lastValue;
                  }
               }
            }
            if( k != 0 && 0.015*tempReal2 != 0.0 )
               outReal[outIdx] = work[12+q];
            else
               outReal[outIdx] = 0.0;
         }
         else
            outReal[outIdx] = 0.0;
         outIdx++;
         i++;
      }
      slot += bars;
      if( slot >= optInTimePeriod )
         slot = 0;
   }

   *outNBElement = outIdx;
   *outBegIdx    = startIdx;

   CIRCBUF_DESTROY(circBuffer);
   CIRCBUF_DESTROY(work);

   return TA_SUCCESS;
}
