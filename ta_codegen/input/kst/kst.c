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
 *  092926 MF,CC  First version (#472).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

int kst_lookback(int optInROC1Period, int optInROC2Period, int optInROC3Period, int optInROC4Period, int optInSMA1Period, int optInSMA2Period, int optInSMA3Period, int optInSMA4Period, int optInSignalPeriod)
{
   int legMax, leg;

   legMax = optInROC1Period + optInSMA1Period - 1;
   leg = optInROC2Period + optInSMA2Period - 1;
   if( leg > legMax ) legMax = leg;
   leg = optInROC3Period + optInSMA3Period - 1;
   if( leg > legMax ) legMax = leg;
   leg = optInROC4Period + optInSMA4Period - 1;
   if( leg > legMax ) legMax = leg;
   return legMax + optInSignalPeriod - 1;
}

TA_RetCode kst(int startIdx, int endIdx,
   const double inReal[],
   int optInROC1Period,
   int optInROC2Period,
   int optInROC3Period,
   int optInROC4Period,
   int optInSMA1Period,
   int optInSMA2Period,
   int optInSMA3Period,
   int optInSMA4Period,
   int optInSignalPeriod,
   int *outBegIdx,
   int *outNBElement,
   double outKST[],
   double outKSTSignal[])
{
   int outIdx, inIdx, lookbackTotal, sigStart;
   int den1, den2, den3, den4;
   double prior, roc, kst, sig;
   double total1, total2, total3, total4, sigTotal;
   double rcma1, rcma2, rcma3, rcma4;
   double tempReal;
   double t0, t1, t2, t3;
   int j, runEndIdx;
   int interval1, interval2, interval3, interval4, sigInterval;
   int next1, next2, next3, next4, sigNext;
   CIRCBUF_PROLOG(ring1,double,30);
   CIRCBUF_PROLOG(ring2,double,30);
   CIRCBUF_PROLOG(ring3,double,30);
   CIRCBUF_PROLOG(ring4,double,30);
   CIRCBUF_PROLOG(sigRing,double,30);

   /* Bit-exact with TA_ROC per leg into TA_SMA, each SMA called at the start
    * its consumer needs: keep sma.c's running-sum order in every sum, its
    * copy at period 1, and the left-to-right weighted sum, or the composite
    * differential stops being exact. The slot each sum's first step reads
    * holds 0.0, so that step is the exact add that ends sma.c's seed. Each
    * ring holds its stage's last SMA-period values, so the only inputs read
    * are the current bar and each leg's lagged denominator, both at or after
    * the slot the outputs write: outKST or outKSTSignal may alias inReal.
    */

   lookbackTotal = kst_lookback( optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx    = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT(ring1,double,optInSMA1Period);
   CIRCBUF_INIT(ring2,double,optInSMA2Period);
   CIRCBUF_INIT(ring3,double,optInSMA3Period);
   CIRCBUF_INIT(ring4,double,optInSMA4Period);
   CIRCBUF_INIT(sigRing,double,optInSignalPeriod);

   sigStart = startIdx - (optInSignalPeriod-1);
   total1 = total2 = total3 = total4 = sigTotal = 0.0;

   inIdx = sigStart - (optInSMA1Period-1);
   den1 = inIdx - optInROC1Period;
   while( inIdx < sigStart )
   {
      prior = inReal[den1];
      den1++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total1 += roc;
      ring1[ring1_Idx] = roc;
      CIRCBUF_NEXT(ring1);
      inIdx++;
   }
   ring1[ring1_Idx] = 0.0;
   inIdx = sigStart - (optInSMA2Period-1);
   den2 = inIdx - optInROC2Period;
   while( inIdx < sigStart )
   {
      prior = inReal[den2];
      den2++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total2 += roc;
      ring2[ring2_Idx] = roc;
      CIRCBUF_NEXT(ring2);
      inIdx++;
   }
   ring2[ring2_Idx] = 0.0;
   inIdx = sigStart - (optInSMA3Period-1);
   den3 = inIdx - optInROC3Period;
   while( inIdx < sigStart )
   {
      prior = inReal[den3];
      den3++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total3 += roc;
      ring3[ring3_Idx] = roc;
      CIRCBUF_NEXT(ring3);
      inIdx++;
   }
   ring3[ring3_Idx] = 0.0;
   inIdx = sigStart - (optInSMA4Period-1);
   den4 = inIdx - optInROC4Period;
   while( inIdx < sigStart )
   {
      prior = inReal[den4];
      den4++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total4 += roc;
      ring4[ring4_Idx] = roc;
      CIRCBUF_NEXT(ring4);
      inIdx++;
   }
   ring4[ring4_Idx] = 0.0;

   interval1 = 4096;
   while( interval1 < 32 * optInSMA1Period )
      interval1 <<= 1;
   interval2 = 4096;
   while( interval2 < 32 * optInSMA2Period )
      interval2 <<= 1;
   interval3 = 4096;
   while( interval3 < 32 * optInSMA3Period )
      interval3 <<= 1;
   interval4 = 4096;
   while( interval4 < 32 * optInSMA4Period )
      interval4 <<= 1;
   sigInterval = 4096;
   while( sigInterval < 32 * optInSignalPeriod )
      sigInterval <<= 1;
   next1 = sigStart + interval1;
   next2 = sigStart + interval2;
   next3 = sigStart + interval3;
   next4 = sigStart + interval4;
   sigNext = startIdx + sigInterval;

   /* Each sum re-sums as sma.c does, counting from its own first output:
    * the legs' from sigStart, the signal's from startIdx.
    */
   inIdx = sigStart;
   while( inIdx < startIdx )
   {
      runEndIdx = startIdx - 1;
      if( next1 <= runEndIdx )
         runEndIdx = next1 - 1;
      if( next2 <= runEndIdx )
         runEndIdx = next2 - 1;
      if( next3 <= runEndIdx )
         runEndIdx = next3 - 1;
      if( next4 <= runEndIdx )
         runEndIdx = next4 - 1;
      while( inIdx <= runEndIdx )
      {
         prior = inReal[den1];
         den1++;
         roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
         total1 += (roc - ring1[ring1_Idx]);
         rcma1 = (optInSMA1Period == 1) ? roc : total1 / (double)optInSMA1Period;
         ring1[ring1_Idx] = roc;
         CIRCBUF_NEXT(ring1);
         prior = inReal[den2];
         den2++;
         roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
         total2 += (roc - ring2[ring2_Idx]);
         rcma2 = (optInSMA2Period == 1) ? roc : total2 / (double)optInSMA2Period;
         ring2[ring2_Idx] = roc;
         CIRCBUF_NEXT(ring2);
         prior = inReal[den3];
         den3++;
         roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
         total3 += (roc - ring3[ring3_Idx]);
         rcma3 = (optInSMA3Period == 1) ? roc : total3 / (double)optInSMA3Period;
         ring3[ring3_Idx] = roc;
         CIRCBUF_NEXT(ring3);
         prior = inReal[den4];
         den4++;
         roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
         total4 += (roc - ring4[ring4_Idx]);
         rcma4 = (optInSMA4Period == 1) ? roc : total4 / (double)optInSMA4Period;
         ring4[ring4_Idx] = roc;
         CIRCBUF_NEXT(ring4);
         kst = rcma1 + 2.0*rcma2 + 3.0*rcma3 + 4.0*rcma4;
         sigTotal += kst;
         sigRing[sigRing_Idx] = kst;
         CIRCBUF_NEXT(sigRing);
         inIdx++;
      }
      if( inIdx <= endIdx && inIdx == next1 )
      {
         t0 = ring1[ring1_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring1_Idx + 1;
         while( j + 3 < optInSMA1Period )
         {
            t1 += ring1[j];
            t2 += ring1[j + 1];
            t3 += ring1[j + 2];
            t0 += ring1[j + 3];
            j += 4;
         }
         if( j < optInSMA1Period )
            t1 += ring1[j];
         if( j + 1 < optInSMA1Period )
            t2 += ring1[j + 1];
         if( j + 2 < optInSMA1Period )
            t3 += ring1[j + 2];
         for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring1_Idx )
         {
            t0 += ring1[j];
            t1 += ring1[j + 1];
            t2 += ring1[j + 2];
            t3 += ring1[j + 3];
            j += 4;
         }
         if( j < ring1_Idx )
            t0 += ring1[j];
         if( j + 1 < ring1_Idx )
            t1 += ring1[j + 1];
         if( j + 2 < ring1_Idx )
            t2 += ring1[j + 2];
         for( j = ring1_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total1 = (t0+t1)+(t2+t3);
         next1 += interval1;
      }
      if( inIdx <= endIdx && inIdx == next2 )
      {
         t0 = ring2[ring2_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring2_Idx + 1;
         while( j + 3 < optInSMA2Period )
         {
            t1 += ring2[j];
            t2 += ring2[j + 1];
            t3 += ring2[j + 2];
            t0 += ring2[j + 3];
            j += 4;
         }
         if( j < optInSMA2Period )
            t1 += ring2[j];
         if( j + 1 < optInSMA2Period )
            t2 += ring2[j + 1];
         if( j + 2 < optInSMA2Period )
            t3 += ring2[j + 2];
         for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring2_Idx )
         {
            t0 += ring2[j];
            t1 += ring2[j + 1];
            t2 += ring2[j + 2];
            t3 += ring2[j + 3];
            j += 4;
         }
         if( j < ring2_Idx )
            t0 += ring2[j];
         if( j + 1 < ring2_Idx )
            t1 += ring2[j + 1];
         if( j + 2 < ring2_Idx )
            t2 += ring2[j + 2];
         for( j = ring2_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total2 = (t0+t1)+(t2+t3);
         next2 += interval2;
      }
      if( inIdx <= endIdx && inIdx == next3 )
      {
         t0 = ring3[ring3_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring3_Idx + 1;
         while( j + 3 < optInSMA3Period )
         {
            t1 += ring3[j];
            t2 += ring3[j + 1];
            t3 += ring3[j + 2];
            t0 += ring3[j + 3];
            j += 4;
         }
         if( j < optInSMA3Period )
            t1 += ring3[j];
         if( j + 1 < optInSMA3Period )
            t2 += ring3[j + 1];
         if( j + 2 < optInSMA3Period )
            t3 += ring3[j + 2];
         for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring3_Idx )
         {
            t0 += ring3[j];
            t1 += ring3[j + 1];
            t2 += ring3[j + 2];
            t3 += ring3[j + 3];
            j += 4;
         }
         if( j < ring3_Idx )
            t0 += ring3[j];
         if( j + 1 < ring3_Idx )
            t1 += ring3[j + 1];
         if( j + 2 < ring3_Idx )
            t2 += ring3[j + 2];
         for( j = ring3_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total3 = (t0+t1)+(t2+t3);
         next3 += interval3;
      }
      if( inIdx <= endIdx && inIdx == next4 )
      {
         t0 = ring4[ring4_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring4_Idx + 1;
         while( j + 3 < optInSMA4Period )
         {
            t1 += ring4[j];
            t2 += ring4[j + 1];
            t3 += ring4[j + 2];
            t0 += ring4[j + 3];
            j += 4;
         }
         if( j < optInSMA4Period )
            t1 += ring4[j];
         if( j + 1 < optInSMA4Period )
            t2 += ring4[j + 1];
         if( j + 2 < optInSMA4Period )
            t3 += ring4[j + 2];
         for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring4_Idx )
         {
            t0 += ring4[j];
            t1 += ring4[j + 1];
            t2 += ring4[j + 2];
            t3 += ring4[j + 3];
            j += 4;
         }
         if( j < ring4_Idx )
            t0 += ring4[j];
         if( j + 1 < ring4_Idx )
            t1 += ring4[j + 1];
         if( j + 2 < ring4_Idx )
            t2 += ring4[j + 2];
         for( j = ring4_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total4 = (t0+t1)+(t2+t3);
         next4 += interval4;
      }
   }
   sigRing[sigRing_Idx] = 0.0;

   outIdx = 0;
   if( optInSMA1Period == 1 || optInSMA2Period == 1 || optInSMA3Period == 1 ||
      optInSMA4Period == 1 || optInSignalPeriod == 1 )
   {
      while( inIdx <= endIdx )
      {
         runEndIdx = endIdx;
         if( next1 <= runEndIdx )
            runEndIdx = next1 - 1;
         if( next2 <= runEndIdx )
            runEndIdx = next2 - 1;
         if( next3 <= runEndIdx )
            runEndIdx = next3 - 1;
         if( next4 <= runEndIdx )
            runEndIdx = next4 - 1;
         if( sigNext <= runEndIdx )
            runEndIdx = sigNext - 1;
         while( inIdx <= runEndIdx )
         {
            prior = inReal[den1];
            den1++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total1 += (roc - ring1[ring1_Idx]);
            rcma1 = (optInSMA1Period == 1) ? roc : total1 / (double)optInSMA1Period;
            ring1[ring1_Idx] = roc;
            CIRCBUF_NEXT(ring1);
            prior = inReal[den2];
            den2++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total2 += (roc - ring2[ring2_Idx]);
            rcma2 = (optInSMA2Period == 1) ? roc : total2 / (double)optInSMA2Period;
            ring2[ring2_Idx] = roc;
            CIRCBUF_NEXT(ring2);
            prior = inReal[den3];
            den3++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total3 += (roc - ring3[ring3_Idx]);
            rcma3 = (optInSMA3Period == 1) ? roc : total3 / (double)optInSMA3Period;
            ring3[ring3_Idx] = roc;
            CIRCBUF_NEXT(ring3);
            prior = inReal[den4];
            den4++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total4 += (roc - ring4[ring4_Idx]);
            rcma4 = (optInSMA4Period == 1) ? roc : total4 / (double)optInSMA4Period;
            ring4[ring4_Idx] = roc;
            CIRCBUF_NEXT(ring4);
            kst = rcma1 + 2.0*rcma2 + 3.0*rcma3 + 4.0*rcma4;
            sigTotal += (kst - sigRing[sigRing_Idx]);
            sig = (optInSignalPeriod == 1) ? kst : sigTotal / (double)optInSignalPeriod;
            sigRing[sigRing_Idx] = kst;
            CIRCBUF_NEXT(sigRing);
            outKST[outIdx] = kst;
            outKSTSignal[outIdx] = sig;
            outIdx++;
            inIdx++;
         }
         if( inIdx <= endIdx && inIdx == next1 )
         {
            t0 = ring1[ring1_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring1_Idx + 1;
            while( j + 3 < optInSMA1Period )
            {
               t1 += ring1[j];
               t2 += ring1[j + 1];
               t3 += ring1[j + 2];
               t0 += ring1[j + 3];
               j += 4;
            }
            if( j < optInSMA1Period )
               t1 += ring1[j];
            if( j + 1 < optInSMA1Period )
               t2 += ring1[j + 1];
            if( j + 2 < optInSMA1Period )
               t3 += ring1[j + 2];
            for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring1_Idx )
            {
               t0 += ring1[j];
               t1 += ring1[j + 1];
               t2 += ring1[j + 2];
               t3 += ring1[j + 3];
               j += 4;
            }
            if( j < ring1_Idx )
               t0 += ring1[j];
            if( j + 1 < ring1_Idx )
               t1 += ring1[j + 1];
            if( j + 2 < ring1_Idx )
               t2 += ring1[j + 2];
            for( j = ring1_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total1 = (t0+t1)+(t2+t3);
            next1 += interval1;
         }
         if( inIdx <= endIdx && inIdx == next2 )
         {
            t0 = ring2[ring2_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring2_Idx + 1;
            while( j + 3 < optInSMA2Period )
            {
               t1 += ring2[j];
               t2 += ring2[j + 1];
               t3 += ring2[j + 2];
               t0 += ring2[j + 3];
               j += 4;
            }
            if( j < optInSMA2Period )
               t1 += ring2[j];
            if( j + 1 < optInSMA2Period )
               t2 += ring2[j + 1];
            if( j + 2 < optInSMA2Period )
               t3 += ring2[j + 2];
            for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring2_Idx )
            {
               t0 += ring2[j];
               t1 += ring2[j + 1];
               t2 += ring2[j + 2];
               t3 += ring2[j + 3];
               j += 4;
            }
            if( j < ring2_Idx )
               t0 += ring2[j];
            if( j + 1 < ring2_Idx )
               t1 += ring2[j + 1];
            if( j + 2 < ring2_Idx )
               t2 += ring2[j + 2];
            for( j = ring2_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total2 = (t0+t1)+(t2+t3);
            next2 += interval2;
         }
         if( inIdx <= endIdx && inIdx == next3 )
         {
            t0 = ring3[ring3_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring3_Idx + 1;
            while( j + 3 < optInSMA3Period )
            {
               t1 += ring3[j];
               t2 += ring3[j + 1];
               t3 += ring3[j + 2];
               t0 += ring3[j + 3];
               j += 4;
            }
            if( j < optInSMA3Period )
               t1 += ring3[j];
            if( j + 1 < optInSMA3Period )
               t2 += ring3[j + 1];
            if( j + 2 < optInSMA3Period )
               t3 += ring3[j + 2];
            for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring3_Idx )
            {
               t0 += ring3[j];
               t1 += ring3[j + 1];
               t2 += ring3[j + 2];
               t3 += ring3[j + 3];
               j += 4;
            }
            if( j < ring3_Idx )
               t0 += ring3[j];
            if( j + 1 < ring3_Idx )
               t1 += ring3[j + 1];
            if( j + 2 < ring3_Idx )
               t2 += ring3[j + 2];
            for( j = ring3_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total3 = (t0+t1)+(t2+t3);
            next3 += interval3;
         }
         if( inIdx <= endIdx && inIdx == next4 )
         {
            t0 = ring4[ring4_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring4_Idx + 1;
            while( j + 3 < optInSMA4Period )
            {
               t1 += ring4[j];
               t2 += ring4[j + 1];
               t3 += ring4[j + 2];
               t0 += ring4[j + 3];
               j += 4;
            }
            if( j < optInSMA4Period )
               t1 += ring4[j];
            if( j + 1 < optInSMA4Period )
               t2 += ring4[j + 1];
            if( j + 2 < optInSMA4Period )
               t3 += ring4[j + 2];
            for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring4_Idx )
            {
               t0 += ring4[j];
               t1 += ring4[j + 1];
               t2 += ring4[j + 2];
               t3 += ring4[j + 3];
               j += 4;
            }
            if( j < ring4_Idx )
               t0 += ring4[j];
            if( j + 1 < ring4_Idx )
               t1 += ring4[j + 1];
            if( j + 2 < ring4_Idx )
               t2 += ring4[j + 2];
            for( j = ring4_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total4 = (t0+t1)+(t2+t3);
            next4 += interval4;
         }
         if( inIdx <= endIdx && inIdx == sigNext )
         {
            t0 = sigRing[sigRing_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = sigRing_Idx + 1;
            while( j + 3 < optInSignalPeriod )
            {
               t1 += sigRing[j];
               t2 += sigRing[j + 1];
               t3 += sigRing[j + 2];
               t0 += sigRing[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod )
               t1 += sigRing[j];
            if( j + 1 < optInSignalPeriod )
               t2 += sigRing[j + 1];
            if( j + 2 < optInSignalPeriod )
               t3 += sigRing[j + 2];
            for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < sigRing_Idx )
            {
               t0 += sigRing[j];
               t1 += sigRing[j + 1];
               t2 += sigRing[j + 2];
               t3 += sigRing[j + 3];
               j += 4;
            }
            if( j < sigRing_Idx )
               t0 += sigRing[j];
            if( j + 1 < sigRing_Idx )
               t1 += sigRing[j + 1];
            if( j + 2 < sigRing_Idx )
               t2 += sigRing[j + 2];
            for( j = sigRing_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sigTotal = (t0+t1)+(t2+t3);
            sigNext += sigInterval;
         }
      }
   }
   else
   {
      while( inIdx <= endIdx )
      {
         runEndIdx = endIdx;
         if( next1 <= runEndIdx )
            runEndIdx = next1 - 1;
         if( next2 <= runEndIdx )
            runEndIdx = next2 - 1;
         if( next3 <= runEndIdx )
            runEndIdx = next3 - 1;
         if( next4 <= runEndIdx )
            runEndIdx = next4 - 1;
         if( sigNext <= runEndIdx )
            runEndIdx = sigNext - 1;
         while( inIdx <= runEndIdx )
         {
            prior = inReal[den1];
            den1++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total1 += (roc - ring1[ring1_Idx]);
            rcma1 = total1 / (double)optInSMA1Period;
            ring1[ring1_Idx] = roc;
            CIRCBUF_NEXT(ring1);
            prior = inReal[den2];
            den2++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total2 += (roc - ring2[ring2_Idx]);
            rcma2 = total2 / (double)optInSMA2Period;
            ring2[ring2_Idx] = roc;
            CIRCBUF_NEXT(ring2);
            prior = inReal[den3];
            den3++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total3 += (roc - ring3[ring3_Idx]);
            rcma3 = total3 / (double)optInSMA3Period;
            ring3[ring3_Idx] = roc;
            CIRCBUF_NEXT(ring3);
            prior = inReal[den4];
            den4++;
            roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
            total4 += (roc - ring4[ring4_Idx]);
            rcma4 = total4 / (double)optInSMA4Period;
            ring4[ring4_Idx] = roc;
            CIRCBUF_NEXT(ring4);
            kst = rcma1 + 2.0*rcma2 + 3.0*rcma3 + 4.0*rcma4;
            sigTotal += (kst - sigRing[sigRing_Idx]);
            sig = sigTotal / (double)optInSignalPeriod;
            sigRing[sigRing_Idx] = kst;
            CIRCBUF_NEXT(sigRing);
            outKST[outIdx] = kst;
            outKSTSignal[outIdx] = sig;
            outIdx++;
            inIdx++;
         }
         if( inIdx <= endIdx && inIdx == next1 )
         {
            t0 = ring1[ring1_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring1_Idx + 1;
            while( j + 3 < optInSMA1Period )
            {
               t1 += ring1[j];
               t2 += ring1[j + 1];
               t3 += ring1[j + 2];
               t0 += ring1[j + 3];
               j += 4;
            }
            if( j < optInSMA1Period )
               t1 += ring1[j];
            if( j + 1 < optInSMA1Period )
               t2 += ring1[j + 1];
            if( j + 2 < optInSMA1Period )
               t3 += ring1[j + 2];
            for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring1_Idx )
            {
               t0 += ring1[j];
               t1 += ring1[j + 1];
               t2 += ring1[j + 2];
               t3 += ring1[j + 3];
               j += 4;
            }
            if( j < ring1_Idx )
               t0 += ring1[j];
            if( j + 1 < ring1_Idx )
               t1 += ring1[j + 1];
            if( j + 2 < ring1_Idx )
               t2 += ring1[j + 2];
            for( j = ring1_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total1 = (t0+t1)+(t2+t3);
            next1 += interval1;
         }
         if( inIdx <= endIdx && inIdx == next2 )
         {
            t0 = ring2[ring2_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring2_Idx + 1;
            while( j + 3 < optInSMA2Period )
            {
               t1 += ring2[j];
               t2 += ring2[j + 1];
               t3 += ring2[j + 2];
               t0 += ring2[j + 3];
               j += 4;
            }
            if( j < optInSMA2Period )
               t1 += ring2[j];
            if( j + 1 < optInSMA2Period )
               t2 += ring2[j + 1];
            if( j + 2 < optInSMA2Period )
               t3 += ring2[j + 2];
            for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring2_Idx )
            {
               t0 += ring2[j];
               t1 += ring2[j + 1];
               t2 += ring2[j + 2];
               t3 += ring2[j + 3];
               j += 4;
            }
            if( j < ring2_Idx )
               t0 += ring2[j];
            if( j + 1 < ring2_Idx )
               t1 += ring2[j + 1];
            if( j + 2 < ring2_Idx )
               t2 += ring2[j + 2];
            for( j = ring2_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total2 = (t0+t1)+(t2+t3);
            next2 += interval2;
         }
         if( inIdx <= endIdx && inIdx == next3 )
         {
            t0 = ring3[ring3_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring3_Idx + 1;
            while( j + 3 < optInSMA3Period )
            {
               t1 += ring3[j];
               t2 += ring3[j + 1];
               t3 += ring3[j + 2];
               t0 += ring3[j + 3];
               j += 4;
            }
            if( j < optInSMA3Period )
               t1 += ring3[j];
            if( j + 1 < optInSMA3Period )
               t2 += ring3[j + 1];
            if( j + 2 < optInSMA3Period )
               t3 += ring3[j + 2];
            for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring3_Idx )
            {
               t0 += ring3[j];
               t1 += ring3[j + 1];
               t2 += ring3[j + 2];
               t3 += ring3[j + 3];
               j += 4;
            }
            if( j < ring3_Idx )
               t0 += ring3[j];
            if( j + 1 < ring3_Idx )
               t1 += ring3[j + 1];
            if( j + 2 < ring3_Idx )
               t2 += ring3[j + 2];
            for( j = ring3_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total3 = (t0+t1)+(t2+t3);
            next3 += interval3;
         }
         if( inIdx <= endIdx && inIdx == next4 )
         {
            t0 = ring4[ring4_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = ring4_Idx + 1;
            while( j + 3 < optInSMA4Period )
            {
               t1 += ring4[j];
               t2 += ring4[j + 1];
               t3 += ring4[j + 2];
               t0 += ring4[j + 3];
               j += 4;
            }
            if( j < optInSMA4Period )
               t1 += ring4[j];
            if( j + 1 < optInSMA4Period )
               t2 += ring4[j + 1];
            if( j + 2 < optInSMA4Period )
               t3 += ring4[j + 2];
            for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < ring4_Idx )
            {
               t0 += ring4[j];
               t1 += ring4[j + 1];
               t2 += ring4[j + 2];
               t3 += ring4[j + 3];
               j += 4;
            }
            if( j < ring4_Idx )
               t0 += ring4[j];
            if( j + 1 < ring4_Idx )
               t1 += ring4[j + 1];
            if( j + 2 < ring4_Idx )
               t2 += ring4[j + 2];
            for( j = ring4_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            total4 = (t0+t1)+(t2+t3);
            next4 += interval4;
         }
         if( inIdx <= endIdx && inIdx == sigNext )
         {
            t0 = sigRing[sigRing_Idx];
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            j = sigRing_Idx + 1;
            while( j + 3 < optInSignalPeriod )
            {
               t1 += sigRing[j];
               t2 += sigRing[j + 1];
               t3 += sigRing[j + 2];
               t0 += sigRing[j + 3];
               j += 4;
            }
            if( j < optInSignalPeriod )
               t1 += sigRing[j];
            if( j + 1 < optInSignalPeriod )
               t2 += sigRing[j + 1];
            if( j + 2 < optInSignalPeriod )
               t3 += sigRing[j + 2];
            for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            j = 0;
            while( j + 3 < sigRing_Idx )
            {
               t0 += sigRing[j];
               t1 += sigRing[j + 1];
               t2 += sigRing[j + 2];
               t3 += sigRing[j + 3];
               j += 4;
            }
            if( j < sigRing_Idx )
               t0 += sigRing[j];
            if( j + 1 < sigRing_Idx )
               t1 += sigRing[j + 1];
            if( j + 2 < sigRing_Idx )
               t2 += sigRing[j + 2];
            for( j = sigRing_Idx & 3; j > 0; j-- )
            {
               tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = tempReal;
            }
            sigTotal = (t0+t1)+(t2+t3);
            sigNext += sigInterval;
         }
      }
   }

   CIRCBUF_DESTROY(ring1);
   CIRCBUF_DESTROY(ring2);
   CIRCBUF_DESTROY(ring3);
   CIRCBUF_DESTROY(ring4);
   CIRCBUF_DESTROY(sigRing);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}

/* A stream selects at period 1 rather than splitting the loop: the split
 * streams as two modes, which is slower per Update.
 */
/* PRAGMA TA_ALT={STREAM,ALL_LANGUAGES} */
TA_RetCode kst_ALT1(int startIdx, int endIdx,
   const double inReal[],
   int optInROC1Period,
   int optInROC2Period,
   int optInROC3Period,
   int optInROC4Period,
   int optInSMA1Period,
   int optInSMA2Period,
   int optInSMA3Period,
   int optInSMA4Period,
   int optInSignalPeriod,
   int *outBegIdx,
   int *outNBElement,
   double outKST[],
   double outKSTSignal[])
{
   int outIdx, inIdx, lookbackTotal, sigStart;
   int den1, den2, den3, den4;
   double prior, roc, kst, sig, sum;
   double total1, total2, total3, total4, sigTotal;
   double rcma1, rcma2, rcma3, rcma4;
   double tempReal;
   double t0, t1, t2, t3;
   int j;
   int interval1, interval2, interval3, interval4, sigInterval;
   int barsUntil1, barsUntil2, barsUntil3, barsUntil4, barsUntilSig;
   CIRCBUF_PROLOG(ring1,double,30);
   CIRCBUF_PROLOG(ring2,double,30);
   CIRCBUF_PROLOG(ring3,double,30);
   CIRCBUF_PROLOG(ring4,double,30);
   CIRCBUF_PROLOG(sigRing,double,30);

   lookbackTotal = kst_lookback( optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod );

   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;

   if( startIdx > endIdx )
   {
      *outBegIdx    = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   CIRCBUF_INIT(ring1,double,optInSMA1Period);
   CIRCBUF_INIT(ring2,double,optInSMA2Period);
   CIRCBUF_INIT(ring3,double,optInSMA3Period);
   CIRCBUF_INIT(ring4,double,optInSMA4Period);
   CIRCBUF_INIT(sigRing,double,optInSignalPeriod);

   sigStart = startIdx - (optInSignalPeriod-1);
   total1 = total2 = total3 = total4 = sigTotal = 0.0;

   inIdx = sigStart - (optInSMA1Period-1);
   den1 = inIdx - optInROC1Period;
   while( inIdx <= sigStart )
   {
      prior = inReal[den1];
      den1++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total1 += roc;
      ring1[ring1_Idx] = roc;
      CIRCBUF_NEXT(ring1);
      inIdx++;
   }
   inIdx = sigStart - (optInSMA2Period-1);
   den2 = inIdx - optInROC2Period;
   while( inIdx <= sigStart )
   {
      prior = inReal[den2];
      den2++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total2 += roc;
      ring2[ring2_Idx] = roc;
      CIRCBUF_NEXT(ring2);
      inIdx++;
   }
   inIdx = sigStart - (optInSMA3Period-1);
   den3 = inIdx - optInROC3Period;
   while( inIdx <= sigStart )
   {
      prior = inReal[den3];
      den3++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total3 += roc;
      ring3[ring3_Idx] = roc;
      CIRCBUF_NEXT(ring3);
      inIdx++;
   }
   inIdx = sigStart - (optInSMA4Period-1);
   den4 = inIdx - optInROC4Period;
   while( inIdx <= sigStart )
   {
      prior = inReal[den4];
      den4++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      total4 += roc;
      ring4[ring4_Idx] = roc;
      CIRCBUF_NEXT(ring4);
      inIdx++;
   }

   interval1 = 4096;
   while( interval1 < 32 * optInSMA1Period )
      interval1 <<= 1;
   interval2 = 4096;
   while( interval2 < 32 * optInSMA2Period )
      interval2 <<= 1;
   interval3 = 4096;
   while( interval3 < 32 * optInSMA3Period )
      interval3 <<= 1;
   interval4 = 4096;
   while( interval4 < 32 * optInSMA4Period )
      interval4 <<= 1;
   sigInterval = 4096;
   while( sigInterval < 32 * optInSignalPeriod )
      sigInterval <<= 1;

   /* sigStart's bar ends each leg's seed, as in sma.c's stream. */
   rcma1 = total1 / (double)optInSMA1Period;
   rcma2 = total2 / (double)optInSMA2Period;
   rcma3 = total3 / (double)optInSMA3Period;
   rcma4 = total4 / (double)optInSMA4Period;
   inIdx = sigStart;
   kst = rcma1 + 2.0*rcma2 + 3.0*rcma3 + 4.0*rcma4;
   sigTotal += kst;
   sigRing[sigRing_Idx] = kst;
   CIRCBUF_NEXT(sigRing);
   inIdx++;
   barsUntil1 = interval1;
   barsUntil2 = interval2;
   barsUntil3 = interval3;
   barsUntil4 = interval4;

   /* The legs' re-sums count from sigStart, so they run through the bars
    * before the first output too.
    */
   while( inIdx <= startIdx )
   {
      barsUntil1--;
      if( TA_UNLIKELY(barsUntil1 <= 0) )
      {
         barsUntil1 = interval1;
         t0 = ring1[ring1_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring1_Idx + 1;
         while( j + 3 < optInSMA1Period )
         {
            t1 += ring1[j];
            t2 += ring1[j + 1];
            t3 += ring1[j + 2];
            t0 += ring1[j + 3];
            j += 4;
         }
         if( j < optInSMA1Period )
            t1 += ring1[j];
         if( j + 1 < optInSMA1Period )
            t2 += ring1[j + 1];
         if( j + 2 < optInSMA1Period )
            t3 += ring1[j + 2];
         for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring1_Idx )
         {
            t0 += ring1[j];
            t1 += ring1[j + 1];
            t2 += ring1[j + 2];
            t3 += ring1[j + 3];
            j += 4;
         }
         if( j < ring1_Idx )
            t0 += ring1[j];
         if( j + 1 < ring1_Idx )
            t1 += ring1[j + 1];
         if( j + 2 < ring1_Idx )
            t2 += ring1[j + 2];
         for( j = ring1_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total1 = (t0+t1)+(t2+t3);
      }
      barsUntil2--;
      if( TA_UNLIKELY(barsUntil2 <= 0) )
      {
         barsUntil2 = interval2;
         t0 = ring2[ring2_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring2_Idx + 1;
         while( j + 3 < optInSMA2Period )
         {
            t1 += ring2[j];
            t2 += ring2[j + 1];
            t3 += ring2[j + 2];
            t0 += ring2[j + 3];
            j += 4;
         }
         if( j < optInSMA2Period )
            t1 += ring2[j];
         if( j + 1 < optInSMA2Period )
            t2 += ring2[j + 1];
         if( j + 2 < optInSMA2Period )
            t3 += ring2[j + 2];
         for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring2_Idx )
         {
            t0 += ring2[j];
            t1 += ring2[j + 1];
            t2 += ring2[j + 2];
            t3 += ring2[j + 3];
            j += 4;
         }
         if( j < ring2_Idx )
            t0 += ring2[j];
         if( j + 1 < ring2_Idx )
            t1 += ring2[j + 1];
         if( j + 2 < ring2_Idx )
            t2 += ring2[j + 2];
         for( j = ring2_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total2 = (t0+t1)+(t2+t3);
      }
      barsUntil3--;
      if( TA_UNLIKELY(barsUntil3 <= 0) )
      {
         barsUntil3 = interval3;
         t0 = ring3[ring3_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring3_Idx + 1;
         while( j + 3 < optInSMA3Period )
         {
            t1 += ring3[j];
            t2 += ring3[j + 1];
            t3 += ring3[j + 2];
            t0 += ring3[j + 3];
            j += 4;
         }
         if( j < optInSMA3Period )
            t1 += ring3[j];
         if( j + 1 < optInSMA3Period )
            t2 += ring3[j + 1];
         if( j + 2 < optInSMA3Period )
            t3 += ring3[j + 2];
         for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring3_Idx )
         {
            t0 += ring3[j];
            t1 += ring3[j + 1];
            t2 += ring3[j + 2];
            t3 += ring3[j + 3];
            j += 4;
         }
         if( j < ring3_Idx )
            t0 += ring3[j];
         if( j + 1 < ring3_Idx )
            t1 += ring3[j + 1];
         if( j + 2 < ring3_Idx )
            t2 += ring3[j + 2];
         for( j = ring3_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total3 = (t0+t1)+(t2+t3);
      }
      barsUntil4--;
      if( TA_UNLIKELY(barsUntil4 <= 0) )
      {
         barsUntil4 = interval4;
         t0 = ring4[ring4_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring4_Idx + 1;
         while( j + 3 < optInSMA4Period )
         {
            t1 += ring4[j];
            t2 += ring4[j + 1];
            t3 += ring4[j + 2];
            t0 += ring4[j + 3];
            j += 4;
         }
         if( j < optInSMA4Period )
            t1 += ring4[j];
         if( j + 1 < optInSMA4Period )
            t2 += ring4[j + 1];
         if( j + 2 < optInSMA4Period )
            t3 += ring4[j + 2];
         for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring4_Idx )
         {
            t0 += ring4[j];
            t1 += ring4[j + 1];
            t2 += ring4[j + 2];
            t3 += ring4[j + 3];
            j += 4;
         }
         if( j < ring4_Idx )
            t0 += ring4[j];
         if( j + 1 < ring4_Idx )
            t1 += ring4[j + 1];
         if( j + 2 < ring4_Idx )
            t2 += ring4[j + 2];
         for( j = ring4_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total4 = (t0+t1)+(t2+t3);
      }
      prior = inReal[den1];
      den1++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total1 + (roc - ring1[ring1_Idx]);
      total1 = sum;
      rcma1 = (optInSMA1Period == 1) ? roc : sum / (double)optInSMA1Period;
      ring1[ring1_Idx] = roc;
      CIRCBUF_NEXT(ring1);
      prior = inReal[den2];
      den2++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total2 + (roc - ring2[ring2_Idx]);
      total2 = sum;
      rcma2 = (optInSMA2Period == 1) ? roc : sum / (double)optInSMA2Period;
      ring2[ring2_Idx] = roc;
      CIRCBUF_NEXT(ring2);
      prior = inReal[den3];
      den3++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total3 + (roc - ring3[ring3_Idx]);
      total3 = sum;
      rcma3 = (optInSMA3Period == 1) ? roc : sum / (double)optInSMA3Period;
      ring3[ring3_Idx] = roc;
      CIRCBUF_NEXT(ring3);
      prior = inReal[den4];
      den4++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total4 + (roc - ring4[ring4_Idx]);
      total4 = sum;
      rcma4 = (optInSMA4Period == 1) ? roc : sum / (double)optInSMA4Period;
      ring4[ring4_Idx] = roc;
      CIRCBUF_NEXT(ring4);
      kst = rcma1 + 2.0*rcma2 + 3.0*rcma3 + 4.0*rcma4;
      sigTotal += kst;
      sigRing[sigRing_Idx] = kst;
      CIRCBUF_NEXT(sigRing);
      inIdx++;
   }

   outIdx = 0;
   outKST[outIdx] = kst;
   outKSTSignal[outIdx] = (optInSignalPeriod == 1) ? kst : sigTotal / (double)optInSignalPeriod;
   outIdx++;
   barsUntilSig = sigInterval;

   while( inIdx <= endIdx )
   {
      barsUntil1--;
      if( TA_UNLIKELY(barsUntil1 <= 0) )
      {
         barsUntil1 = interval1;
         t0 = ring1[ring1_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring1_Idx + 1;
         while( j + 3 < optInSMA1Period )
         {
            t1 += ring1[j];
            t2 += ring1[j + 1];
            t3 += ring1[j + 2];
            t0 += ring1[j + 3];
            j += 4;
         }
         if( j < optInSMA1Period )
            t1 += ring1[j];
         if( j + 1 < optInSMA1Period )
            t2 += ring1[j + 1];
         if( j + 2 < optInSMA1Period )
            t3 += ring1[j + 2];
         for( j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring1_Idx )
         {
            t0 += ring1[j];
            t1 += ring1[j + 1];
            t2 += ring1[j + 2];
            t3 += ring1[j + 3];
            j += 4;
         }
         if( j < ring1_Idx )
            t0 += ring1[j];
         if( j + 1 < ring1_Idx )
            t1 += ring1[j + 1];
         if( j + 2 < ring1_Idx )
            t2 += ring1[j + 2];
         for( j = ring1_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total1 = (t0+t1)+(t2+t3);
      }
      barsUntil2--;
      if( TA_UNLIKELY(barsUntil2 <= 0) )
      {
         barsUntil2 = interval2;
         t0 = ring2[ring2_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring2_Idx + 1;
         while( j + 3 < optInSMA2Period )
         {
            t1 += ring2[j];
            t2 += ring2[j + 1];
            t3 += ring2[j + 2];
            t0 += ring2[j + 3];
            j += 4;
         }
         if( j < optInSMA2Period )
            t1 += ring2[j];
         if( j + 1 < optInSMA2Period )
            t2 += ring2[j + 1];
         if( j + 2 < optInSMA2Period )
            t3 += ring2[j + 2];
         for( j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring2_Idx )
         {
            t0 += ring2[j];
            t1 += ring2[j + 1];
            t2 += ring2[j + 2];
            t3 += ring2[j + 3];
            j += 4;
         }
         if( j < ring2_Idx )
            t0 += ring2[j];
         if( j + 1 < ring2_Idx )
            t1 += ring2[j + 1];
         if( j + 2 < ring2_Idx )
            t2 += ring2[j + 2];
         for( j = ring2_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total2 = (t0+t1)+(t2+t3);
      }
      barsUntil3--;
      if( TA_UNLIKELY(barsUntil3 <= 0) )
      {
         barsUntil3 = interval3;
         t0 = ring3[ring3_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring3_Idx + 1;
         while( j + 3 < optInSMA3Period )
         {
            t1 += ring3[j];
            t2 += ring3[j + 1];
            t3 += ring3[j + 2];
            t0 += ring3[j + 3];
            j += 4;
         }
         if( j < optInSMA3Period )
            t1 += ring3[j];
         if( j + 1 < optInSMA3Period )
            t2 += ring3[j + 1];
         if( j + 2 < optInSMA3Period )
            t3 += ring3[j + 2];
         for( j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring3_Idx )
         {
            t0 += ring3[j];
            t1 += ring3[j + 1];
            t2 += ring3[j + 2];
            t3 += ring3[j + 3];
            j += 4;
         }
         if( j < ring3_Idx )
            t0 += ring3[j];
         if( j + 1 < ring3_Idx )
            t1 += ring3[j + 1];
         if( j + 2 < ring3_Idx )
            t2 += ring3[j + 2];
         for( j = ring3_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total3 = (t0+t1)+(t2+t3);
      }
      barsUntil4--;
      if( TA_UNLIKELY(barsUntil4 <= 0) )
      {
         barsUntil4 = interval4;
         t0 = ring4[ring4_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = ring4_Idx + 1;
         while( j + 3 < optInSMA4Period )
         {
            t1 += ring4[j];
            t2 += ring4[j + 1];
            t3 += ring4[j + 2];
            t0 += ring4[j + 3];
            j += 4;
         }
         if( j < optInSMA4Period )
            t1 += ring4[j];
         if( j + 1 < optInSMA4Period )
            t2 += ring4[j + 1];
         if( j + 2 < optInSMA4Period )
            t3 += ring4[j + 2];
         for( j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < ring4_Idx )
         {
            t0 += ring4[j];
            t1 += ring4[j + 1];
            t2 += ring4[j + 2];
            t3 += ring4[j + 3];
            j += 4;
         }
         if( j < ring4_Idx )
            t0 += ring4[j];
         if( j + 1 < ring4_Idx )
            t1 += ring4[j + 1];
         if( j + 2 < ring4_Idx )
            t2 += ring4[j + 2];
         for( j = ring4_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         total4 = (t0+t1)+(t2+t3);
      }
      barsUntilSig--;
      if( TA_UNLIKELY(barsUntilSig <= 0) )
      {
         barsUntilSig = sigInterval;
         t0 = sigRing[sigRing_Idx];
         t1 = 0.0;
         t2 = 0.0;
         t3 = 0.0;
         j = sigRing_Idx + 1;
         while( j + 3 < optInSignalPeriod )
         {
            t1 += sigRing[j];
            t2 += sigRing[j + 1];
            t3 += sigRing[j + 2];
            t0 += sigRing[j + 3];
            j += 4;
         }
         if( j < optInSignalPeriod )
            t1 += sigRing[j];
         if( j + 1 < optInSignalPeriod )
            t2 += sigRing[j + 1];
         if( j + 2 < optInSignalPeriod )
            t3 += sigRing[j + 2];
         for( j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         j = 0;
         while( j + 3 < sigRing_Idx )
         {
            t0 += sigRing[j];
            t1 += sigRing[j + 1];
            t2 += sigRing[j + 2];
            t3 += sigRing[j + 3];
            j += 4;
         }
         if( j < sigRing_Idx )
            t0 += sigRing[j];
         if( j + 1 < sigRing_Idx )
            t1 += sigRing[j + 1];
         if( j + 2 < sigRing_Idx )
            t2 += sigRing[j + 2];
         for( j = sigRing_Idx & 3; j > 0; j-- )
         {
            tempReal = t0;
            t0 = t1;
            t1 = t2;
            t2 = t3;
            t3 = tempReal;
         }
         sigTotal = (t0+t1)+(t2+t3);
      }
      prior = inReal[den1];
      den1++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total1 + (roc - ring1[ring1_Idx]);
      total1 = sum;
      rcma1 = (optInSMA1Period == 1) ? roc : sum / (double)optInSMA1Period;
      ring1[ring1_Idx] = roc;
      CIRCBUF_NEXT(ring1);
      prior = inReal[den2];
      den2++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total2 + (roc - ring2[ring2_Idx]);
      total2 = sum;
      rcma2 = (optInSMA2Period == 1) ? roc : sum / (double)optInSMA2Period;
      ring2[ring2_Idx] = roc;
      CIRCBUF_NEXT(ring2);
      prior = inReal[den3];
      den3++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total3 + (roc - ring3[ring3_Idx]);
      total3 = sum;
      rcma3 = (optInSMA3Period == 1) ? roc : sum / (double)optInSMA3Period;
      ring3[ring3_Idx] = roc;
      CIRCBUF_NEXT(ring3);
      prior = inReal[den4];
      den4++;
      roc = (prior != 0.0) ? ((inReal[inIdx]/prior)-1.0)*100.0 : 0.0;
      sum = total4 + (roc - ring4[ring4_Idx]);
      total4 = sum;
      rcma4 = (optInSMA4Period == 1) ? roc : sum / (double)optInSMA4Period;
      ring4[ring4_Idx] = roc;
      CIRCBUF_NEXT(ring4);
      kst = rcma1 + 2.0*rcma2 + 3.0*rcma3 + 4.0*rcma4;
      sum = sigTotal + (kst - sigRing[sigRing_Idx]);
      sigTotal = sum;
      sig = (optInSignalPeriod == 1) ? kst : sum / (double)optInSignalPeriod;
      sigRing[sigRing_Idx] = kst;
      CIRCBUF_NEXT(sigRing);
      outKST[outIdx] = kst;
      outKSTSignal[outIdx] = sig;
      outIdx++;
      inIdx++;
   }

   CIRCBUF_DESTROY(ring1);
   CIRCBUF_DESTROY(ring2);
   CIRCBUF_DESTROY(ring3);
   CIRCBUF_DESTROY(ring4);
   CIRCBUF_DESTROY(sigRing);

   *outBegIdx    = startIdx;
   *outNBElement = outIdx;

   return TA_SUCCESS;
}
