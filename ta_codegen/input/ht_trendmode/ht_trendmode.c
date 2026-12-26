/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120802 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  071226 MF,CC  Stream: rewrite the raw-price trendline backward sum
 *                for(i<DCPeriodInt) sum += inReal[idx--] (idx = today) as a
 *                constant-cap padded loop for(j<50) if(j<DCPeriodInt) sum +=
 *                inReal[today-j]. Bit-identical (same terms, same order); the
 *                literal cap lets the streaming rescan-window machinery bound it,
 *                and a separate counter j keeps it distinct from the DC-phase
 *                circular-buffer loop (which still uses i).
 *  100726 MF,CC  #492. The Auto rule sized on when the flags of two starts
 *                stop disagreeing.
 *  122326 MF,CC  Reuse the sines and cosines of a cycle period.
 */

int ht_trendmode_lookback(void)
{
   /*  31 input are skip
    * +32 output are skip to account for misc lookback
    * ---
    *  63 Total Lookback
    *
    * 31 is for being compatible with Tradestation.
    * See mama_lookback for an explanation of the "32".
    *
    * The flag of two starts is equal or not, at either level: the Auto count
    * buys a rarer late disagreement.
    */
   return 63 + TA_UNSTABLE( TA_FUNC_UNST_HT_TRENDMODE, 120 + 20 * X );
}

TA_RetCode ht_trendmode(int startIdx, int endIdx,
   const double inReal[],
   int *outBegIdx, int *outNBElement,
   int outInteger[])
{
   int outIdx, i, j;
   int lookbackTotal, today;
   double tempReal, tempReal2;

   double adjustedPrevPeriod, period;

   /* Variable used for the price smoother (a weighted moving average). */
   int trailingWMAIdx;
   double periodWMASum, periodWMASub, trailingWMAValue;
   double smoothedValue;

   /* Variable to keep track of the last 3 ITrend */
   double iTrend1, iTrend2, iTrend3;

   /* Variables used for the Hilbert Transormation */
   const double a = 0.0962;
   const double b = 0.5769;
   double hilbertTempReal;
   int hilbertIdx;

   double detrender_Odd[3];
   double detrender_Even[3];
   double detrender;
   double prev_detrender_Odd;
   double prev_detrender_Even;
   double prev_detrender_input_Odd;
   double prev_detrender_input_Even;
   double Q1_Odd[3];
   double Q1_Even[3];
   double Q1;
   double prev_Q1_Odd;
   double prev_Q1_Even;
   double prev_Q1_input_Odd;
   double prev_Q1_input_Even;
   double jI_Odd[3];
   double jI_Even[3];
   double jI;
   double prev_jI_Odd;
   double prev_jI_Even;
   double prev_jI_input_Odd;
   double prev_jI_input_Even;
   double jQ_Odd[3];
   double jQ_Even[3];
   double jQ;
   double prev_jQ_Odd;
   double prev_jQ_Even;
   double prev_jQ_input_Odd;
   double prev_jQ_input_Even;

   double Q2, I2, prevQ2, prevI2, Re, Im;

   double I1ForOddPrev2,  I1ForOddPrev3;
   double I1ForEvenPrev2, I1ForEvenPrev3;

   double rad2Deg, deg2Rad, constDeg2RadBy360;

   double todayValue, smoothPeriod;

   /* Variable used to keep track of the previous
    * smooth price. In the case of this algorithm,
    * we will never need more than 50 values.
    */
   CIRCBUF_PROLOG(smoothPrice,double,50);
   CIRCBUF_INIT_LOCAL_ONLY(smoothPrice,double);
   int idx;

   /* Variable used to calculate the dominant cycle phase */
   int DCPeriodInt;
   double DCPhase, DCPeriod, imagPart, realPart;

   /* The angles of the last DCPeriodInt, which often repeats from bar to bar. */
   int rowPeriod;
   double rowSin[50];
   double rowCos[50];
   double sinAngle, cosAngle;

   /* Variable used to calculate the trend mode */
   int daysInTrend, trend;
   double prevDCPhase, trendline;
   double prevSine, prevLeadSine, sine, leadSine;

   /* circular buffer already declared */

   iTrend1 = iTrend2 = iTrend3 = 0.0;
   daysInTrend  = 0;
   prevDCPhase  = DCPhase  = 0.0;
   prevSine     = sine     = 0.0;
   prevLeadSine = leadSine = 0.0;

   /* The following could be replaced by constant eventually. */
   tempReal = atan(1);
   rad2Deg = 45.0/tempReal;
   deg2Rad = 1.0/rad2Deg;
   constDeg2RadBy360 = tempReal*8.0;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = ht_trendmode_lookback();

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

   *outBegIdx = startIdx;

   /* Initialize the price smoother, which is simply a weighted
    * moving average of the price.
    * To understand this algorithm, I strongly suggest to understand
    * first how TA_WMA is done.
    */
   trailingWMAIdx = startIdx - lookbackTotal;
   today = trailingWMAIdx;

   /* Initialization is same as WMA, except loop is unrolled
    * for speed optimization.
    */
   tempReal = inReal[today++];
   periodWMASub = tempReal;
   periodWMASum = tempReal;
   tempReal = inReal[today++];
   periodWMASub += tempReal;
   periodWMASum += tempReal*2.0;
   tempReal = inReal[today++];
   periodWMASub += tempReal;
   periodWMASum += tempReal*3.0;

   trailingWMAValue = 0.0;

   /* Subsequent WMA value are evaluated by using
    * the DO_PRICE_WMA macro.
    */

   i = 34;
   do
   {
      tempReal = inReal[today++];
      periodWMASub += tempReal;
      periodWMASub -= trailingWMAValue;
      periodWMASum += tempReal*4.0;
      trailingWMAValue = inReal[trailingWMAIdx++];
      smoothedValue = periodWMASum*0.1;
      periodWMASum -= periodWMASub;
   } while( --i != 0);

   /* Initialize the circular buffers used by the hilbert
    * transform logic.
    * A buffer is used for odd day and another for even days.
    * This minimize the number of memory access and floating point
    * operations needed (note also that by using static circular buffer,
    * no large dynamic memory allocation is needed for storing
    * intermediate calculation!).
    */
   hilbertIdx = 0;

   detrender_Odd[0] = 0.0; detrender_Odd[1] = 0.0; detrender_Odd[2] = 0.0;
   detrender_Even[0] = 0.0; detrender_Even[1] = 0.0; detrender_Even[2] = 0.0;
   detrender = 0.0;
   prev_detrender_Odd = 0.0; prev_detrender_Even = 0.0;
   prev_detrender_input_Odd = 0.0; prev_detrender_input_Even = 0.0;
   Q1_Odd[0] = 0.0; Q1_Odd[1] = 0.0; Q1_Odd[2] = 0.0;
   Q1_Even[0] = 0.0; Q1_Even[1] = 0.0; Q1_Even[2] = 0.0;
   Q1 = 0.0;
   prev_Q1_Odd = 0.0; prev_Q1_Even = 0.0;
   prev_Q1_input_Odd = 0.0; prev_Q1_input_Even = 0.0;
   jI_Odd[0] = 0.0; jI_Odd[1] = 0.0; jI_Odd[2] = 0.0;
   jI_Even[0] = 0.0; jI_Even[1] = 0.0; jI_Even[2] = 0.0;
   jI = 0.0;
   prev_jI_Odd = 0.0; prev_jI_Even = 0.0;
   prev_jI_input_Odd = 0.0; prev_jI_input_Even = 0.0;
   jQ_Odd[0] = 0.0; jQ_Odd[1] = 0.0; jQ_Odd[2] = 0.0;
   jQ_Even[0] = 0.0; jQ_Even[1] = 0.0; jQ_Even[2] = 0.0;
   jQ = 0.0;
   prev_jQ_Odd = 0.0; prev_jQ_Even = 0.0;
   prev_jQ_input_Odd = 0.0; prev_jQ_input_Even = 0.0;

   period = 0.0;
   outIdx = 0;

   prevI2 = prevQ2 = 0.0;
   Re     = Im     = 0.0;
   I1ForOddPrev3 = I1ForEvenPrev3 = 0.0;
   I1ForOddPrev2 = I1ForEvenPrev2 = 0.0;
   smoothPeriod  = 0.0;

   rowPeriod = 0;

   for( i=0; i < 50; i++ )
      smoothPrice[i] = 0.0;

   /* The code is speed optimized and is most likely very
    * hard to follow if you do not already know well the
    * original algorithm.
    * To understadn better, it is strongly suggested to look
    * first at the Excel implementation in "test_MAMA.xls" included
    * in this package.
    */
   DCPhase = 0.0;
   while( today <= endIdx )
   {
      adjustedPrevPeriod = (0.075*period)+0.54;

      todayValue = inReal[today];
      periodWMASub += todayValue;
      periodWMASub -= trailingWMAValue;
      periodWMASum += todayValue*4.0;
      trailingWMAValue = inReal[trailingWMAIdx++];
      smoothedValue = periodWMASum*0.1;
      periodWMASum -= periodWMASub;

      /* Remember the smoothedValue into the smoothPrice
       * circular buffer.
       */
      smoothPrice[smoothPrice_Idx] = smoothedValue;

      if( (today%2) == 0 )
      {
         /* Do the Hilbert Transforms for even price bar */
         hilbertTempReal = a * smoothedValue;
         detrender = -detrender_Even[hilbertIdx];
         detrender_Even[hilbertIdx] = hilbertTempReal;
         detrender += hilbertTempReal;
         detrender -= prev_detrender_Even;
         prev_detrender_Even = b * prev_detrender_input_Even;
         detrender += prev_detrender_Even;
         prev_detrender_input_Even = smoothedValue;
         detrender *= adjustedPrevPeriod;
         hilbertTempReal = a * detrender;
         Q1 = -Q1_Even[hilbertIdx];
         Q1_Even[hilbertIdx] = hilbertTempReal;
         Q1 += hilbertTempReal;
         Q1 -= prev_Q1_Even;
         prev_Q1_Even = b * prev_Q1_input_Even;
         Q1 += prev_Q1_Even;
         prev_Q1_input_Even = detrender;
         Q1 *= adjustedPrevPeriod;
         hilbertTempReal = a * I1ForEvenPrev3;
         jI = -jI_Even[hilbertIdx];
         jI_Even[hilbertIdx] = hilbertTempReal;
         jI += hilbertTempReal;
         jI -= prev_jI_Even;
         prev_jI_Even = b * prev_jI_input_Even;
         jI += prev_jI_Even;
         prev_jI_input_Even = I1ForEvenPrev3;
         jI *= adjustedPrevPeriod;
         hilbertTempReal = a * Q1;
         jQ = -jQ_Even[hilbertIdx];
         jQ_Even[hilbertIdx] = hilbertTempReal;
         jQ += hilbertTempReal;
         jQ -= prev_jQ_Even;
         prev_jQ_Even = b * prev_jQ_input_Even;
         jQ += prev_jQ_Even;
         prev_jQ_input_Even = Q1;
         jQ *= adjustedPrevPeriod;
         if( ++hilbertIdx == 3 )
            hilbertIdx = 0;

         Q2 = (0.2*(Q1 + jI)) + (0.8*prevQ2);
         I2 = (0.2*(I1ForEvenPrev3 - jQ)) + (0.8*prevI2);

         /* The variable I1 is the detrender delayed for
          * 3 price bars.
          *
          * Save the current detrender value for being
          * used by the "odd" logic later.
          */
         I1ForOddPrev3 = I1ForOddPrev2;
         I1ForOddPrev2 = detrender;
      }
      else
      {
         /* Do the Hilbert Transforms for odd price bar */
         hilbertTempReal = a * smoothedValue;
         detrender = -detrender_Odd[hilbertIdx];
         detrender_Odd[hilbertIdx] = hilbertTempReal;
         detrender += hilbertTempReal;
         detrender -= prev_detrender_Odd;
         prev_detrender_Odd = b * prev_detrender_input_Odd;
         detrender += prev_detrender_Odd;
         prev_detrender_input_Odd = smoothedValue;
         detrender *= adjustedPrevPeriod;
         hilbertTempReal = a * detrender;
         Q1 = -Q1_Odd[hilbertIdx];
         Q1_Odd[hilbertIdx] = hilbertTempReal;
         Q1 += hilbertTempReal;
         Q1 -= prev_Q1_Odd;
         prev_Q1_Odd = b * prev_Q1_input_Odd;
         Q1 += prev_Q1_Odd;
         prev_Q1_input_Odd = detrender;
         Q1 *= adjustedPrevPeriod;
         hilbertTempReal = a * I1ForOddPrev3;
         jI = -jI_Odd[hilbertIdx];
         jI_Odd[hilbertIdx] = hilbertTempReal;
         jI += hilbertTempReal;
         jI -= prev_jI_Odd;
         prev_jI_Odd = b * prev_jI_input_Odd;
         jI += prev_jI_Odd;
         prev_jI_input_Odd = I1ForOddPrev3;
         jI *= adjustedPrevPeriod;
         hilbertTempReal = a * Q1;
         jQ = -jQ_Odd[hilbertIdx];
         jQ_Odd[hilbertIdx] = hilbertTempReal;
         jQ += hilbertTempReal;
         jQ -= prev_jQ_Odd;
         prev_jQ_Odd = b * prev_jQ_input_Odd;
         jQ += prev_jQ_Odd;
         prev_jQ_input_Odd = Q1;
         jQ *= adjustedPrevPeriod;

         Q2 = (0.2*(Q1 + jI)) + (0.8*prevQ2);
         I2 = (0.2*(I1ForOddPrev3 - jQ)) + (0.8*prevI2);

         /* The varaiable I1 is the detrender delayed for
          * 3 price bars.
          *
          * Save the current detrender value for being
          * used by the "even" logic later.
          */
         I1ForEvenPrev3 = I1ForEvenPrev2;
         I1ForEvenPrev2 = detrender;
      }

      /* Adjust the period for next price bar */
      Re = (0.2*((I2*prevI2)+(Q2*prevQ2)))+(0.8*Re);
      Im = (0.2*((I2*prevQ2)-(Q2*prevI2)))+(0.8*Im);
      prevQ2 = Q2;
      prevI2 = I2;
      tempReal = period;
      if( (Im != 0.0) && (Re != 0.0) )
         period = 360.0 / (atan(Im/Re)*rad2Deg);
      tempReal2 = 1.5*tempReal;
      if( period > tempReal2)
         period = tempReal2;
      tempReal2 = 0.67*tempReal;
      if( period < tempReal2 )
         period = tempReal2;
      if( period < 6 )
         period = 6;
      else if( period > 50 )
         period = 50;
      period = (0.2*period) + (0.8 * tempReal);

      smoothPeriod = (0.33*period)+(0.67*smoothPeriod);

      /* Compute Dominant Cycle Phase */
      prevDCPhase = DCPhase;
      DCPeriod    = smoothPeriod+0.5;
      /* A NaN period has no int value, and C leaves converting one undefined. */
      if( DCPeriod >= 0.0 )
         DCPeriodInt = (int)DCPeriod;
      else
         DCPeriodInt = 0;
      realPart = 0.0;
      imagPart = 0.0;

      /* idx is used to iterate for up to 50 of the last
       * value of smoothPrice.
       */
      idx = smoothPrice_Idx;
      if( DCPeriodInt == rowPeriod )
      {
         for( i=0; i < DCPeriodInt; i++ )
         {
            tempReal2 = smoothPrice[idx];
            realPart += rowSin[i]*tempReal2;
            imagPart += rowCos[i]*tempReal2;
            if( idx == 0 )
               idx = 50-1;
            else
               idx--;
         }
      }
      else
      {
         for( i=0; i < DCPeriodInt; i++ )
         {
            tempReal  = ((double)i*constDeg2RadBy360)/(double)DCPeriodInt;
            sinAngle = sin(tempReal);
            cosAngle = cos(tempReal);
            rowSin[i] = sinAngle;
            rowCos[i] = cosAngle;
            tempReal2 = smoothPrice[idx];
            realPart += sinAngle*tempReal2;
            imagPart += cosAngle*tempReal2;
            if( idx == 0 )
               idx = 50-1;
            else
               idx--;
         }
         rowPeriod = DCPeriodInt;
      }

      tempReal = fabs(imagPart);
      if( tempReal > 0.0 )
         DCPhase = atan(realPart/imagPart)*rad2Deg;
      else if( tempReal <= 0.01 )
      {
         if( realPart < 0.0 )
            DCPhase -= 90.0;
         else if( realPart > 0.0 )
            DCPhase += 90.0;
      }
      DCPhase += 90.0;

      /* Compensate for one bar lag of the weighted moving average */
      DCPhase += 360.0 / smoothPeriod;
      if( imagPart < 0.0 )
         DCPhase += 180.0;
      if( DCPhase > 315.0 )
         DCPhase -= 360.0;

      prevSine     = sine;
      prevLeadSine = leadSine;
      sine     = sin(DCPhase*deg2Rad);
      leadSine = sin((DCPhase+45)*deg2Rad);

      /* Compute Trendline */
      DCPeriod    = smoothPeriod+0.5;
      /* A NaN period has no int value, and C leaves converting one undefined. */
      if( DCPeriod >= 0.0 )
         DCPeriodInt = (int)DCPeriod;
      else
         DCPeriodInt = 0;

      /* Average the RAW price over the dominant cycle period.
       * Unlike the DC-phase loop above (which reads the smoothPrice
       * circular buffer), the iTrend average reads the raw price,
       * exactly as published (Ehlers, "Rocket Science for Traders":
       * ITrend sums Price, not SmoothPrice). See issue #88.
       */
      /* DCPeriodInt never exceeds 50: that bound is what sizes the stream's window. */
      tempReal = 0.0;
      for( j=0; j < 50 && j < DCPeriodInt; j++ )
         tempReal += inReal[today-j];

      if( DCPeriodInt > 0 )
         tempReal = tempReal/(double)DCPeriodInt;

      trendline = (4.0*tempReal + 3.0*iTrend1 + 2.0*iTrend2 + iTrend3) / 10.0;
      iTrend3   = iTrend2;
      iTrend2   = iTrend1;
      iTrend1   = tempReal;

      /* Compute the trend Mode , and assume trend by default */
      trend = 1;

      /* Measure days in trend from last crossing of the SineWave Indicator lines */
      if( ((sine > leadSine) && (prevSine <= prevLeadSine)) ||
         ((sine < leadSine) && (prevSine >= prevLeadSine)) )
      {
         daysInTrend = 0;
         trend = 0;
      }

      daysInTrend++;

      if( daysInTrend < (0.5*smoothPeriod) )
         trend = 0;

      tempReal = DCPhase - prevDCPhase;
      if( (smoothPeriod != 0.0) &&
         ((tempReal > (0.67*360.0/smoothPeriod)) && (tempReal < (1.5*360.0/smoothPeriod))) )
      {
         trend = 0;
      }

      tempReal = smoothPrice[smoothPrice_Idx];
      if( (trendline != 0.0) && (fabs( (tempReal - trendline)/trendline ) >= 0.015) )
         trend = 1;

      if( today >= startIdx )
      {
         outInteger[outIdx++] = trend;
      }

      /* Ooof... let's do the next price bar now! */
      CIRCBUF_NEXT(smoothPrice);
      today++;
   }

   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,ALL_LANGUAGES} a stream handle has no room for the angles of every period */
TA_RetCode ht_trendmode_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int *outBegIdx, int *outNBElement,
   int outInteger[])
{
   int outIdx, i, j;
   int lookbackTotal, today;
   double tempReal, tempReal2;

   double adjustedPrevPeriod, period;

   /* Variable used for the price smoother (a weighted moving average). */
   int trailingWMAIdx;
   double periodWMASum, periodWMASub, trailingWMAValue;
   double smoothedValue;

   /* Variable to keep track of the last 3 ITrend */
   double iTrend1, iTrend2, iTrend3;

   /* Variables used for the Hilbert Transormation */
   const double a = 0.0962;
   const double b = 0.5769;
   double hilbertTempReal;
   int hilbertIdx;

   double detrender_Odd[3];
   double detrender_Even[3];
   double detrender;
   double prev_detrender_Odd;
   double prev_detrender_Even;
   double prev_detrender_input_Odd;
   double prev_detrender_input_Even;
   double Q1_Odd[3];
   double Q1_Even[3];
   double Q1;
   double prev_Q1_Odd;
   double prev_Q1_Even;
   double prev_Q1_input_Odd;
   double prev_Q1_input_Even;
   double jI_Odd[3];
   double jI_Even[3];
   double jI;
   double prev_jI_Odd;
   double prev_jI_Even;
   double prev_jI_input_Odd;
   double prev_jI_input_Even;
   double jQ_Odd[3];
   double jQ_Even[3];
   double jQ;
   double prev_jQ_Odd;
   double prev_jQ_Even;
   double prev_jQ_input_Odd;
   double prev_jQ_input_Even;

   double Q2, I2, prevQ2, prevI2, Re, Im;

   double I1ForOddPrev2,  I1ForOddPrev3;
   double I1ForEvenPrev2, I1ForEvenPrev3;

   double rad2Deg, deg2Rad, constDeg2RadBy360;

   double todayValue, smoothPeriod;

   /* Variable used to keep track of the previous
    * smooth price. In the case of this algorithm,
    * we will never need more than 50 values.
    */
   CIRCBUF_PROLOG(smoothPrice,double,50);
   CIRCBUF_INIT_LOCAL_ONLY(smoothPrice,double);
   int idx;

   /* Variable used to calculate the dominant cycle phase */
   int DCPeriodInt;
   double DCPhase, DCPeriod, imagPart, realPart;

   /* The sine and cosine of the i-th of N angles, at sinCos[row*row - row + 2*i],
    * filled when a bar first needs them. A long call gives each N a row of its
    * own. A short one holds a single row: a buffer for all of them would cost it
    * more than it saves.
    */
   CIRCBUF_PROLOG(sinCos,double,2550);
   int rowPeriod[51];
   int row, lastRow, rowStart, k;

   /* Variable used to calculate the trend mode */
   int daysInTrend, trend;
   double prevDCPhase, trendline;
   double prevSine, prevLeadSine, sine, leadSine;

   /* circular buffer already declared */

   iTrend1 = iTrend2 = iTrend3 = 0.0;
   daysInTrend  = 0;
   prevDCPhase  = DCPhase  = 0.0;
   prevSine     = sine     = 0.0;
   prevLeadSine = leadSine = 0.0;

   /* The following could be replaced by constant eventually. */
   tempReal = atan(1);
   rad2Deg = 45.0/tempReal;
   deg2Rad = 1.0/rad2Deg;
   constDeg2RadBy360 = tempReal*8.0;

   /* Identify the minimum number of price bar needed
    * to calculate at least one output.
    */
   lookbackTotal = ht_trendmode_lookback();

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

   if( endIdx-startIdx < 20 )
   {
      lastRow = 0;
      i = 100;
   }
   else
   {
      lastRow = 50;
      i = 2550;
   }
   CIRCBUF_INIT( sinCos, double, i );

   *outBegIdx = startIdx;

   /* Initialize the price smoother, which is simply a weighted
    * moving average of the price.
    * To understand this algorithm, I strongly suggest to understand
    * first how TA_WMA is done.
    */
   trailingWMAIdx = startIdx - lookbackTotal;
   today = trailingWMAIdx;

   /* Initialization is same as WMA, except loop is unrolled
    * for speed optimization.
    */
   tempReal = inReal[today++];
   periodWMASub = tempReal;
   periodWMASum = tempReal;
   tempReal = inReal[today++];
   periodWMASub += tempReal;
   periodWMASum += tempReal*2.0;
   tempReal = inReal[today++];
   periodWMASub += tempReal;
   periodWMASum += tempReal*3.0;

   trailingWMAValue = 0.0;

   /* Subsequent WMA value are evaluated by using
    * the DO_PRICE_WMA macro.
    */

   i = 34;
   do
   {
      tempReal = inReal[today++];
      periodWMASub += tempReal;
      periodWMASub -= trailingWMAValue;
      periodWMASum += tempReal*4.0;
      trailingWMAValue = inReal[trailingWMAIdx++];
      smoothedValue = periodWMASum*0.1;
      periodWMASum -= periodWMASub;
   } while( --i != 0);

   /* Initialize the circular buffers used by the hilbert
    * transform logic.
    * A buffer is used for odd day and another for even days.
    * This minimize the number of memory access and floating point
    * operations needed (note also that by using static circular buffer,
    * no large dynamic memory allocation is needed for storing
    * intermediate calculation!).
    */
   hilbertIdx = 0;

   detrender_Odd[0] = 0.0; detrender_Odd[1] = 0.0; detrender_Odd[2] = 0.0;
   detrender_Even[0] = 0.0; detrender_Even[1] = 0.0; detrender_Even[2] = 0.0;
   detrender = 0.0;
   prev_detrender_Odd = 0.0; prev_detrender_Even = 0.0;
   prev_detrender_input_Odd = 0.0; prev_detrender_input_Even = 0.0;
   Q1_Odd[0] = 0.0; Q1_Odd[1] = 0.0; Q1_Odd[2] = 0.0;
   Q1_Even[0] = 0.0; Q1_Even[1] = 0.0; Q1_Even[2] = 0.0;
   Q1 = 0.0;
   prev_Q1_Odd = 0.0; prev_Q1_Even = 0.0;
   prev_Q1_input_Odd = 0.0; prev_Q1_input_Even = 0.0;
   jI_Odd[0] = 0.0; jI_Odd[1] = 0.0; jI_Odd[2] = 0.0;
   jI_Even[0] = 0.0; jI_Even[1] = 0.0; jI_Even[2] = 0.0;
   jI = 0.0;
   prev_jI_Odd = 0.0; prev_jI_Even = 0.0;
   prev_jI_input_Odd = 0.0; prev_jI_input_Even = 0.0;
   jQ_Odd[0] = 0.0; jQ_Odd[1] = 0.0; jQ_Odd[2] = 0.0;
   jQ_Even[0] = 0.0; jQ_Even[1] = 0.0; jQ_Even[2] = 0.0;
   jQ = 0.0;
   prev_jQ_Odd = 0.0; prev_jQ_Even = 0.0;
   prev_jQ_input_Odd = 0.0; prev_jQ_input_Even = 0.0;

   period = 0.0;
   outIdx = 0;

   prevI2 = prevQ2 = 0.0;
   Re     = Im     = 0.0;
   I1ForOddPrev3 = I1ForEvenPrev3 = 0.0;
   I1ForOddPrev2 = I1ForEvenPrev2 = 0.0;
   smoothPeriod  = 0.0;

   for( i=0; i < 50; i++ )
      smoothPrice[i] = 0.0;

   for( i=0; i <= 50; i++ )
      rowPeriod[i] = 0;

   /* The code is speed optimized and is most likely very
    * hard to follow if you do not already know well the
    * original algorithm.
    * To understadn better, it is strongly suggested to look
    * first at the Excel implementation in "test_MAMA.xls" included
    * in this package.
    */
   DCPhase = 0.0;
   while( today <= endIdx )
   {
      adjustedPrevPeriod = (0.075*period)+0.54;

      todayValue = inReal[today];
      periodWMASub += todayValue;
      periodWMASub -= trailingWMAValue;
      periodWMASum += todayValue*4.0;
      trailingWMAValue = inReal[trailingWMAIdx++];
      smoothedValue = periodWMASum*0.1;
      periodWMASum -= periodWMASub;

      /* Remember the smoothedValue into the smoothPrice
       * circular buffer.
       */
      smoothPrice[smoothPrice_Idx] = smoothedValue;

      if( (today%2) == 0 )
      {
         /* Do the Hilbert Transforms for even price bar */
         hilbertTempReal = a * smoothedValue;
         detrender = -detrender_Even[hilbertIdx];
         detrender_Even[hilbertIdx] = hilbertTempReal;
         detrender += hilbertTempReal;
         detrender -= prev_detrender_Even;
         prev_detrender_Even = b * prev_detrender_input_Even;
         detrender += prev_detrender_Even;
         prev_detrender_input_Even = smoothedValue;
         detrender *= adjustedPrevPeriod;
         hilbertTempReal = a * detrender;
         Q1 = -Q1_Even[hilbertIdx];
         Q1_Even[hilbertIdx] = hilbertTempReal;
         Q1 += hilbertTempReal;
         Q1 -= prev_Q1_Even;
         prev_Q1_Even = b * prev_Q1_input_Even;
         Q1 += prev_Q1_Even;
         prev_Q1_input_Even = detrender;
         Q1 *= adjustedPrevPeriod;
         hilbertTempReal = a * I1ForEvenPrev3;
         jI = -jI_Even[hilbertIdx];
         jI_Even[hilbertIdx] = hilbertTempReal;
         jI += hilbertTempReal;
         jI -= prev_jI_Even;
         prev_jI_Even = b * prev_jI_input_Even;
         jI += prev_jI_Even;
         prev_jI_input_Even = I1ForEvenPrev3;
         jI *= adjustedPrevPeriod;
         hilbertTempReal = a * Q1;
         jQ = -jQ_Even[hilbertIdx];
         jQ_Even[hilbertIdx] = hilbertTempReal;
         jQ += hilbertTempReal;
         jQ -= prev_jQ_Even;
         prev_jQ_Even = b * prev_jQ_input_Even;
         jQ += prev_jQ_Even;
         prev_jQ_input_Even = Q1;
         jQ *= adjustedPrevPeriod;
         if( ++hilbertIdx == 3 )
            hilbertIdx = 0;

         Q2 = (0.2*(Q1 + jI)) + (0.8*prevQ2);
         I2 = (0.2*(I1ForEvenPrev3 - jQ)) + (0.8*prevI2);

         /* The variable I1 is the detrender delayed for
          * 3 price bars.
          *
          * Save the current detrender value for being
          * used by the "odd" logic later.
          */
         I1ForOddPrev3 = I1ForOddPrev2;
         I1ForOddPrev2 = detrender;
      }
      else
      {
         /* Do the Hilbert Transforms for odd price bar */
         hilbertTempReal = a * smoothedValue;
         detrender = -detrender_Odd[hilbertIdx];
         detrender_Odd[hilbertIdx] = hilbertTempReal;
         detrender += hilbertTempReal;
         detrender -= prev_detrender_Odd;
         prev_detrender_Odd = b * prev_detrender_input_Odd;
         detrender += prev_detrender_Odd;
         prev_detrender_input_Odd = smoothedValue;
         detrender *= adjustedPrevPeriod;
         hilbertTempReal = a * detrender;
         Q1 = -Q1_Odd[hilbertIdx];
         Q1_Odd[hilbertIdx] = hilbertTempReal;
         Q1 += hilbertTempReal;
         Q1 -= prev_Q1_Odd;
         prev_Q1_Odd = b * prev_Q1_input_Odd;
         Q1 += prev_Q1_Odd;
         prev_Q1_input_Odd = detrender;
         Q1 *= adjustedPrevPeriod;
         hilbertTempReal = a * I1ForOddPrev3;
         jI = -jI_Odd[hilbertIdx];
         jI_Odd[hilbertIdx] = hilbertTempReal;
         jI += hilbertTempReal;
         jI -= prev_jI_Odd;
         prev_jI_Odd = b * prev_jI_input_Odd;
         jI += prev_jI_Odd;
         prev_jI_input_Odd = I1ForOddPrev3;
         jI *= adjustedPrevPeriod;
         hilbertTempReal = a * Q1;
         jQ = -jQ_Odd[hilbertIdx];
         jQ_Odd[hilbertIdx] = hilbertTempReal;
         jQ += hilbertTempReal;
         jQ -= prev_jQ_Odd;
         prev_jQ_Odd = b * prev_jQ_input_Odd;
         jQ += prev_jQ_Odd;
         prev_jQ_input_Odd = Q1;
         jQ *= adjustedPrevPeriod;

         Q2 = (0.2*(Q1 + jI)) + (0.8*prevQ2);
         I2 = (0.2*(I1ForOddPrev3 - jQ)) + (0.8*prevI2);

         /* The varaiable I1 is the detrender delayed for
          * 3 price bars.
          *
          * Save the current detrender value for being
          * used by the "even" logic later.
          */
         I1ForEvenPrev3 = I1ForEvenPrev2;
         I1ForEvenPrev2 = detrender;
      }

      /* Adjust the period for next price bar */
      Re = (0.2*((I2*prevI2)+(Q2*prevQ2)))+(0.8*Re);
      Im = (0.2*((I2*prevQ2)-(Q2*prevI2)))+(0.8*Im);
      prevQ2 = Q2;
      prevI2 = I2;
      tempReal = period;
      if( (Im != 0.0) && (Re != 0.0) )
         period = 360.0 / (atan(Im/Re)*rad2Deg);
      tempReal2 = 1.5*tempReal;
      if( period > tempReal2)
         period = tempReal2;
      tempReal2 = 0.67*tempReal;
      if( period < tempReal2 )
         period = tempReal2;
      if( period < 6 )
         period = 6;
      else if( period > 50 )
         period = 50;
      period = (0.2*period) + (0.8 * tempReal);

      smoothPeriod = (0.33*period)+(0.67*smoothPeriod);

      /* Compute Dominant Cycle Phase */
      prevDCPhase = DCPhase;
      DCPeriod    = smoothPeriod+0.5;
      /* A NaN period has no int value, and C leaves converting one undefined. */
      if( DCPeriod >= 0.0 )
         DCPeriodInt = (int)DCPeriod;
      else
         DCPeriodInt = 0;
      realPart = 0.0;
      imagPart = 0.0;

      row = DCPeriodInt;
      if( row > lastRow )
         row = lastRow;
      rowStart = row*row - row;
      if( rowPeriod[row] != DCPeriodInt )
      {
         rowPeriod[row] = DCPeriodInt;
         k = rowStart;
         for( i=0; i < DCPeriodInt; i++ )
         {
            tempReal = ((double)i*constDeg2RadBy360)/(double)DCPeriodInt;
            sinCos[k+1] = cos(tempReal);
            sinCos[k]   = sin(tempReal);
            k += 2;
         }
      }

      /* idx is used to iterate for up to 50 of the last
       * value of smoothPrice.
       */
      idx = smoothPrice_Idx;
      k = rowStart;
      for( i=0; i < DCPeriodInt; i++ )
      {
         tempReal2 = smoothPrice[idx];
         realPart += sinCos[k]*tempReal2;
         imagPart += sinCos[k+1]*tempReal2;
         k += 2;
         if( idx == 0 )
            idx = 50-1;
         else
            idx--;
      }

      tempReal = fabs(imagPart);
      if( tempReal > 0.0 )
         DCPhase = atan(realPart/imagPart)*rad2Deg;
      else if( tempReal <= 0.01 )
      {
         if( realPart < 0.0 )
            DCPhase -= 90.0;
         else if( realPart > 0.0 )
            DCPhase += 90.0;
      }
      DCPhase += 90.0;

      /* Compensate for one bar lag of the weighted moving average */
      DCPhase += 360.0 / smoothPeriod;
      if( imagPart < 0.0 )
         DCPhase += 180.0;
      if( DCPhase > 315.0 )
         DCPhase -= 360.0;

      prevSine     = sine;
      prevLeadSine = leadSine;
      sine     = sin(DCPhase*deg2Rad);
      leadSine = sin((DCPhase+45)*deg2Rad);

      /* Compute Trendline */
      DCPeriod    = smoothPeriod+0.5;
      /* A NaN period has no int value, and C leaves converting one undefined. */
      if( DCPeriod >= 0.0 )
         DCPeriodInt = (int)DCPeriod;
      else
         DCPeriodInt = 0;

      /* Average the RAW price over the dominant cycle period.
       * Unlike the DC-phase loop above (which reads the smoothPrice
       * circular buffer), the iTrend average reads the raw price,
       * exactly as published (Ehlers, "Rocket Science for Traders":
       * ITrend sums Price, not SmoothPrice). See issue #88.
       */
      /* DCPeriodInt never exceeds 50: that bound is what sizes the stream's window. */
      tempReal = 0.0;
      for( j=0; j < 50 && j < DCPeriodInt; j++ )
         tempReal += inReal[today-j];

      if( DCPeriodInt > 0 )
         tempReal = tempReal/(double)DCPeriodInt;

      trendline = (4.0*tempReal + 3.0*iTrend1 + 2.0*iTrend2 + iTrend3) / 10.0;
      iTrend3   = iTrend2;
      iTrend2   = iTrend1;
      iTrend1   = tempReal;

      /* Compute the trend Mode , and assume trend by default */
      trend = 1;

      /* Measure days in trend from last crossing of the SineWave Indicator lines */
      if( ((sine > leadSine) && (prevSine <= prevLeadSine)) ||
         ((sine < leadSine) && (prevSine >= prevLeadSine)) )
      {
         daysInTrend = 0;
         trend = 0;
      }

      daysInTrend++;

      if( daysInTrend < (0.5*smoothPeriod) )
         trend = 0;

      tempReal = DCPhase - prevDCPhase;
      if( (smoothPeriod != 0.0) &&
         ((tempReal > (0.67*360.0/smoothPeriod)) && (tempReal < (1.5*360.0/smoothPeriod))) )
      {
         trend = 0;
      }

      tempReal = smoothPrice[smoothPrice_Idx];
      if( (trendline != 0.0) && (fabs( (tempReal - trendline)/trendline ) >= 0.015) )
         trend = 1;

      if( today >= startIdx )
      {
         outInteger[outIdx++] = trend;
      }

      /* Ooof... let's do the next price bar now! */
      CIRCBUF_NEXT(smoothPrice);
      today++;
   }

   CIRCBUF_DESTROY(sinCos);

   *outNBElement = outIdx;

   return TA_SUCCESS;
}
