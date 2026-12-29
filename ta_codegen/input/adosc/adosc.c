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
 *  120802 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  100726 MF,CC  #492. Under an Auto level the bars its two EMAs' cancelling costs.
 *  122926 MF,CC  #780 C and Rust batch divide 32 bars at a time, apart from the
 *                running sums. Bit-identical.
 */

int adosc_lookback(int optInFastPeriod, int optInSlowPeriod)
{
   int slowestPeriod;

   /* Use the slowest EMA period to evaluate the total lookback. */
   if( optInFastPeriod < optInSlowPeriod )
      slowestPeriod = optInSlowPeriod;
   else
      slowestPeriod = optInFastPeriod;

   /* Both EMAs seed on one value at one bar, so two starts differ by a fast
    * term less a slow one, and the two can cancel in the first outputs: an
    * Auto level is held against what is left.
    */
   return ema_lookback( slowestPeriod )
   + TA_UNSTABLE_AUTO( TA_FUNC_UNST_EMA,
      ta_auto_stabilization_adosc( min( optInFastPeriod, optInSlowPeriod ),
      max( optInFastPeriod, optInSlowPeriod ) ) );
}

TA_RetCode adosc(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   const double inVolume[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal;
   double high, low, close, tmp;

   double slowEMA, slowk, one_minus_slowk;
   double fastEMA, fastk, one_minus_fastk;
   double ad;

   /* Implementation Note:
    *     The fastEMA varaible is not neceseraly the
    *     fastest EMA.
    *     In the same way, slowEMA is not neceseraly the
    *     slowest EMA.
    *
    *     The ADOSC is always the (fastEMA - slowEMA) regardless
    *     of the period specified. In other word:
    *
    *     ADOSC(3,10) = EMA(3,AD) - EMA(10,AD)
    *
    *        while
    *
    *     ADOSC(10,3) = EMA(10,AD)- EMA(3,AD)
    *
    *     In the first case the EMA(3) is truly a faster EMA,
    *     while in the second case, the EMA(10) is still call
    *     fastEMA in the algorithm, even if it is in fact slower.
    *
    *     This gives more flexibility to the user if they want to
    *     experiment with unusual parameter settings.
    */

   /* Adjust startIdx to account for the lookback period. */
   lookbackTotal = adosc_lookback( optInFastPeriod, optInSlowPeriod );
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
   today  = startIdx-lookbackTotal;

   /* The following variables are used to
    * calculate the "ad".
    */
   ad = 0.0;

   /* Constants for EMA. Each pair must sum to exactly 1.0, or a flat A/D
    * line drifts off its level.
    */
   one_minus_fastk = ((double)(optInFastPeriod - 1)) / ((double)(optInFastPeriod + 1));
   fastk = 1.0 - one_minus_fastk;
   if( one_minus_fastk < 0.5 ) one_minus_fastk = 1.0 - fastk;

   one_minus_slowk = ((double)(optInSlowPeriod - 1)) / ((double)(optInSlowPeriod + 1));
   slowk = 1.0 - one_minus_slowk;
   if( one_minus_slowk < 0.5 ) one_minus_slowk = 1.0 - slowk;

   /* Initialize the two EMA
    *
    * Use the same range of initialization inputs for
    * both EMA and simply seed with the first A/D value.
    *
    * Note: Metastock do the same.
    */
   high  = inHigh[today];
   low   = inLow[today];
   tmp   = high-low;
   close = inClose[today];
   if( tmp > 0.0 )
      ad += (((close-low)-(high-close))/tmp)*((double)inVolume[today]);
   today++;
   fastEMA = ad;
   slowEMA = ad;

   /* Initialize the EMA and skip the unstable period. */
   while( today < startIdx )
   {
      high  = inHigh[today];
      low   = inLow[today];
      tmp   = high-low;
      close = inClose[today];
      if( tmp > 0.0 )
         ad += (((close-low)-(high-close))/tmp)*((double)inVolume[today]);
      today++;
      fastEMA = (fastk*ad)+(one_minus_fastk*fastEMA);
      slowEMA = (slowk*ad)+(one_minus_slowk*slowEMA);
   }

   /* Perform the calculation for the requested range */
   outIdx = 0;
   while( today <= endIdx )
   {
      high  = inHigh[today];
      low   = inLow[today];
      tmp   = high-low;
      close = inClose[today];
      if( tmp > 0.0 )
         ad += (((close-low)-(high-close))/tmp)*((double)inVolume[today]);
      today++;
      fastEMA = (fastk*ad)+(one_minus_fastk*fastEMA);
      slowEMA = (slowk*ad)+(one_minus_slowk*slowEMA);

      outReal[outIdx++] = fastEMA - slowEMA;
   }
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* PRAGMA TA_ALT={BATCH,C} the divides leave the running sums, so they run as vectors */
/* PRAGMA TA_ALT={BATCH,RUST} */
TA_RetCode adosc_ALT1(int startIdx, int endIdx,
   const double inHigh[],
   const double inLow[],
   const double inClose[],
   const double inVolume[],
   int optInFastPeriod,
   int optInSlowPeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   int today, outIdx, lookbackTotal, k, nbBar, nbBlock;
   double high, low, close, tmp, flow;
   double slowEMA, slowk, one_minus_slowk;
   double fastEMA, fastk, one_minus_fastk;
   double ad;
   CIRCBUF_PROLOG( work, double, 32 );
   lookbackTotal = adosc_lookback( optInFastPeriod, optInSlowPeriod );
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }
   *outBegIdx = startIdx;
   today  = startIdx-lookbackTotal;
   ad = 0.0;
   one_minus_fastk = ((double)(optInFastPeriod - 1)) / ((double)(optInFastPeriod + 1));
   fastk = 1.0 - one_minus_fastk;
   if( one_minus_fastk < 0.5 ) one_minus_fastk = 1.0 - fastk;
   one_minus_slowk = ((double)(optInSlowPeriod - 1)) / ((double)(optInSlowPeriod + 1));
   slowk = 1.0 - one_minus_slowk;
   if( one_minus_slowk < 0.5 ) one_minus_slowk = 1.0 - slowk;
   high  = inHigh[today];
   low   = inLow[today];
   tmp   = high-low;
   close = inClose[today];
   if( tmp > 0.0 )
      ad += (((close-low)-(high-close))/tmp)*((double)inVolume[today]);
   today++;
   fastEMA = ad;
   slowEMA = ad;
   while( today < startIdx )
   {
      high  = inHigh[today];
      low   = inLow[today];
      tmp   = high-low;
      close = inClose[today];
      if( tmp > 0.0 )
         ad += (((close-low)-(high-close))/tmp)*((double)inVolume[today]);
      today++;
      fastEMA = (fastk*ad)+(one_minus_fastk*fastEMA);
      slowEMA = (slowk*ad)+(one_minus_slowk*slowEMA);
   }
   outIdx = 0;
   CIRCBUF_INIT( work, double, 32 );
   nbBar = endIdx-startIdx+1;
   while( nbBar > 0 )
   {
      nbBlock = nbBar < 32 ? nbBar : 32;
      for( k=0; k < nbBlock; k++ )
      {
         tmp = inHigh[today+k]-inLow[today+k];
         flow = (((inClose[today+k]-inLow[today+k])-(inHigh[today+k]-inClose[today+k]))/tmp)*inVolume[today+k];
         work[k] = flow;
         if( !(tmp > 0.0) )
            work[k] = -0.0;
      }
      for( k=0; k < nbBlock; k++ )
      {
         ad += work[k];
         fastEMA = (fastk*ad)+(one_minus_fastk*fastEMA);
         slowEMA = (slowk*ad)+(one_minus_slowk*slowEMA);
         outReal[outIdx+k] = fastEMA - slowEMA;
      }
      today += nbBlock;
      outIdx += nbBlock;
      nbBar -= nbBlock;
   }
   *outNBElement = outIdx;
   CIRCBUF_DESTROY( work );
   return TA_SUCCESS;
}
