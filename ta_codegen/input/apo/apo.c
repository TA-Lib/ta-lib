/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AA       Andrew Atkinson
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112400 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  062804 MF     Resolve div by zero bug on limit case.
 *  020605 AA     Fix #1117666 Lookback & out-of-bound bug.
 *  071126 MF,CC  Rewrite the combine into flat error-guards and a single-cursor
 *                offset index (offset = fastNb - *outNBElement). Bit-identical,
 *                streamable, and index-safe.
 *  092826 MF,CC  #459 fuse the fast and slow SMA into one pass over the input:
 *                two running sums, no intermediate buffer, no allocation.
 *                Bit-identical.
 *  092826 MF,CC  Fuse the fast and slow EMA into one pass (#459).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  121426 MF,CC  Fix #690. SMA path in TA_SMA's running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

int apo_lookback(int optInFastPeriod, int optInSlowPeriod, TA_MAType optInMAType)
{
   /* The slow MA is the key factor determining the lookback period. */
   return ma_lookback( max(optInSlowPeriod,optInFastPeriod), optInMAType );
}

TA_RetCode apo(int startIdx, int endIdx,
   const double inReal[],
   int optInFastPeriod,
   int optInSlowPeriod,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outReal[])
{
   double *tempBuffer;
   TA_RetCode retCode;
   int tempInteger;
   int fastBeg, fastNb;
   int offset;
   int i;

   /* Nothing to produce: the range ends before the lookback. Return before
    * touching anything.
    *
    * Without this the fast MA below runs first, and its lookback is SMALLER
    * than apo's own — so it reads the whole range and computes a result the
    * empty slow MA then discards. Observably identical (the slow MA's own early
    * return already yields 0,0 here), but it is the difference between "a range
    * that ends before the lookback reads nothing" being true of this function and
    * being false: with a caller-supplied inReal that stops short of endIdx, that
    * discarded work is an out-of-bounds read. Pinned by the zero-length no-I/O
    * probe over every guarded core.
    */
   if( ma_lookback( max(optInSlowPeriod,optInFastPeriod), optInMAType ) > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }

   if( optInMAType == TA_MAType_SMA )
   {
      /* SMA fast path: the fast window is the newest optInFastPeriod bars of the
       * slow one, so ONE pass over the input serves both moving averages - two
       * running sums, no intermediate buffer and no allocation, where the general
       * path below makes two passes and allocates the fast MA in full.
       *
       * Bit-identical to that path. Each sum sees exactly the add/subtract
       * sequence TA_SMA gives it at its own period, starting from its own first
       * output bar - which is why the fast sum is walked alone over the bars the
       * slow MA does not reach (its running total is path-dependent, so arriving
       * at the first output bar by a shorter route would change the low bits) -
       * and each quotient is the total divided by the period. Each leaving value
       * starts at 0.0, so the first step is the exact add that ends TA_SMA's seed.
       *
       * inReal may alias outReal, as it may in the general path. outReal[_outIdx]
       * is written at bar _i with _outIdx <= _i-optInSlowPeriod+1 <= both trailing
       * indices, and both trailing bars are read before that write, so no bar is
       * overwritten before its last read.
       *
       * Every read is inside [0, endIdx]: the guard above leaves the slow
       * lookback no greater than endIdx, and the public tier rejects
       * endIdx < startIdx, so _slowStart <= endIdx and the seeding loops stop
       * one bar below it. There is nothing left for an empty-output arm to
       * catch, which is why this path has none.
       */
      double _fastTotal, _slowTotal, _fastLeaving, _slowLeaving;
      int _i, _j, _outIdx, _fastStart, _slowStart, _fastTrailing, _slowTrailing;
      int _fastInterval, _slowInterval, _fastNext, _slowNext, _runEndIdx;
      double t0, t1, t2, t3, _tempReal;

      /* Make sure slow is really slower than the fast period! if not, swap... */
      if( optInSlowPeriod < optInFastPeriod )
      {
         tempInteger     = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
      }

      _fastStart = optInFastPeriod - 1;
      if( _fastStart < startIdx )
         _fastStart = startIdx;
      _slowStart = optInSlowPeriod - 1;
      if( _slowStart < startIdx )
         _slowStart = startIdx;

      _fastTrailing = _fastStart - (optInFastPeriod - 1);
      _fastTotal = 0.0;
      _fastLeaving = 0.0;
      for( _j=_fastTrailing; _j < _fastStart; _j++ )
         _fastTotal += inReal[_j];

      _slowTrailing = _slowStart - (optInSlowPeriod - 1);
      _slowTotal = 0.0;
      _slowLeaving = 0.0;
      for( _j=_slowTrailing; _j < _slowStart; _j++ )
         _slowTotal += inReal[_j];

      _fastInterval = 4096;
      while( _fastInterval < 32 * optInFastPeriod )
         _fastInterval <<= 1;
      _slowInterval = 4096;
      while( _slowInterval < 32 * optInSlowPeriod )
         _slowInterval <<= 1;
      _fastNext = _fastStart + _fastInterval;
      _slowNext = _slowStart + _slowInterval;

      _outIdx = 0;
      _i = _fastStart;
      while( _i <= endIdx )
      {
         _runEndIdx = endIdx;
         if( _fastNext <= _runEndIdx )
            _runEndIdx = _fastNext - 1;
         if( _slowNext <= _runEndIdx )
            _runEndIdx = _slowNext - 1;
         if( _i < _slowStart )
         {
            /* The bars the fast MA has and the slow one does not: advance the fast sum
             * alone. No output, but the sum must arrive at _slowStart along the same
             * path TA_SMA would have taken.
             */
            if( _slowStart <= _runEndIdx )
               _runEndIdx = _slowStart - 1;
            while( _i <= _runEndIdx )
            {
               _fastTotal += (inReal[_i] - _fastLeaving);
               _fastLeaving = inReal[_fastTrailing];
               _fastTrailing++;
               _i++;
            }
         }
         else
         {
            while( _i <= _runEndIdx )
            {
               _fastTotal += (inReal[_i] - _fastLeaving);
               _fastLeaving = inReal[_fastTrailing];
               _fastTrailing++;

               _slowTotal += (inReal[_i] - _slowLeaving);
               _slowLeaving = inReal[_slowTrailing];
               _slowTrailing++;

               outReal[_outIdx] = _fastTotal / (double)optInFastPeriod
               - _slowTotal / (double)optInSlowPeriod;
               _outIdx++;
               _i++;
            }
         }

         /* sma.c's re-sum of the previous window, in its order, on each
          * sum's own bars. */
         if( _i <= endIdx && _i == _fastNext )
         {
            t0 = _fastLeaving;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            _j = _i - (optInFastPeriod - 1);
            while( _j + 3 < _i )
            {
               t1 += inReal[_j];
               t2 += inReal[_j + 1];
               t3 += inReal[_j + 2];
               t0 += inReal[_j + 3];
               _j += 4;
            }
            if( _j < _i )
               t1 += inReal[_j];
            if( _j + 1 < _i )
               t2 += inReal[_j + 1];
            if( _j + 2 < _i )
               t3 += inReal[_j + 2];
            for( _j = optInFastPeriod & 3; _j > 0; _j-- )
            {
               _tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = _tempReal;
            }
            _fastTotal = (t0+t1)+(t2+t3);
            _fastNext += _fastInterval;
         }
         if( _i <= endIdx && _i == _slowNext )
         {
            t0 = _slowLeaving;
            t1 = 0.0;
            t2 = 0.0;
            t3 = 0.0;
            _j = _i - (optInSlowPeriod - 1);
            while( _j + 3 < _i )
            {
               t1 += inReal[_j];
               t2 += inReal[_j + 1];
               t3 += inReal[_j + 2];
               t0 += inReal[_j + 3];
               _j += 4;
            }
            if( _j < _i )
               t1 += inReal[_j];
            if( _j + 1 < _i )
               t2 += inReal[_j + 1];
            if( _j + 2 < _i )
               t3 += inReal[_j + 2];
            for( _j = optInSlowPeriod & 3; _j > 0; _j-- )
            {
               _tempReal = t0;
               t0 = t1;
               t1 = t2;
               t2 = t3;
               t3 = _tempReal;
            }
            _slowTotal = (t0+t1)+(t2+t3);
            _slowNext += _slowInterval;
         }
      }

      *outBegIdx = _slowStart;
      *outNBElement = _outIdx;
      return TA_SUCCESS;
   }

   if( optInMAType == TA_MAType_EMA )
   {
      /* EMA fast path: both recursions in one loop, no buffer. Bit-identical to
       * the general path only while each EMA is seeded on the bar TA_EMA seeds
       * it and keeps ema.c's recursion spelling: under SMA_SEED the fast EMA
       * starts earlier than the slow one, and a shared seed bar would change
       * every output.
       */
      double _eFastK, _eSlowK, _eFast, _eSlow, _eX;
      double _eFastBeta, _eSlowBeta;
      int _eN, _eToday, _eFastToday, _eSlowToday, _eSlowStart, _eOutIdx;

      if( optInSlowPeriod < optInFastPeriod )
      {
         tempInteger     = optInSlowPeriod;
         optInSlowPeriod = optInFastPeriod;
         optInFastPeriod = tempInteger;
      }

      _eFastBeta = ((double)(optInFastPeriod - 1)) / ((double)(optInFastPeriod + 1));
      _eFastK = 1.0 - _eFastBeta;
      if( _eFastBeta < 0.5 ) _eFastBeta = 1.0 - _eFastK;
      _eSlowBeta = ((double)(optInSlowPeriod - 1)) / ((double)(optInSlowPeriod + 1));
      _eSlowK = 1.0 - _eSlowBeta;
      if( _eSlowBeta < 0.5 ) _eSlowBeta = 1.0 - _eSlowK;

      _eFastToday = ema_lookback( optInFastPeriod );
      if( _eFastToday < startIdx )
         _eFastToday = startIdx;
      _eFastToday -= ema_lookback( optInFastPeriod );
      _eSlowStart = ema_lookback( optInSlowPeriod );
      if( _eSlowStart < startIdx )
         _eSlowStart = startIdx;
      _eSlowToday = _eSlowStart - ema_lookback( optInSlowPeriod );

      /* The first-bar seed: both EMA start on inReal[0], as each does in
       * the general path, so the two stay bit-identical.
       */
      if( TA_GetEMAVariation() == TA_EMAVariation_FIRST_BAR_SEED )
      {
         _eFast = inReal[0];
         _eSlow = inReal[0];
         _eToday = 1;
         while( _eToday <= _eSlowStart )
         {
            _eX = inReal[_eToday++];
            _eFast = _eFastK * _eX + _eFastBeta * _eFast;
            _eSlow = _eSlowK * _eX + _eSlowBeta * _eSlow;
         }
      }
      else
      {
         _eFast = 0.0;
         for( _eN = 0; _eN < optInFastPeriod; _eN++ )
            _eFast += inReal[_eFastToday++];
         _eFast = _eFast / optInFastPeriod;
         while( _eFastToday <= _eSlowStart )
            _eFast = _eFastK * inReal[_eFastToday++] + _eFastBeta * _eFast;

         _eSlow = 0.0;
         for( _eN = 0; _eN < optInSlowPeriod; _eN++ )
            _eSlow += inReal[_eSlowToday++];
         _eSlow = _eSlow / optInSlowPeriod;
         while( _eSlowToday <= _eSlowStart )
            _eSlow = _eSlowK * inReal[_eSlowToday++] + _eSlowBeta * _eSlow;
      }

      _eOutIdx = 0;
      outReal[_eOutIdx] = _eFast - _eSlow;
      _eOutIdx++;
      _eToday = _eSlowStart + 1;
      while( _eToday <= endIdx )
      {
         _eX = inReal[_eToday++];
         _eFast = _eFastK * _eX + _eFastBeta * _eFast;
         _eSlow = _eSlowK * _eX + _eSlowBeta * _eSlow;
         outReal[_eOutIdx] = _eFast - _eSlow;
         _eOutIdx++;
      }

      *outBegIdx = _eSlowStart;
      *outNBElement = _eOutIdx;
      return TA_SUCCESS;
   }

   /* Allocate an intermediate buffer. */
   tempBuffer = malloc((endIdx-startIdx+1) * sizeof(double));
   if( !tempBuffer )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_ALLOC_ERR;
   }

   /* Make sure slow is really slower than
    * the fast period! if not, swap...
    */
   if( optInSlowPeriod < optInFastPeriod )
   {
      /* swap */
      tempInteger     = optInSlowPeriod;
      optInSlowPeriod = optInFastPeriod;
      optInFastPeriod = tempInteger;
   }

   /* Calculate the fast MA into the tempBuffer. */
   retCode = ma( startIdx, endIdx,
      inReal,
      optInFastPeriod,
      optInMAType,
      &fastBeg, &fastNb,
      tempBuffer );
   if( retCode != TA_SUCCESS )
   {
      free( tempBuffer );
      return retCode;
   }

   /* Calculate the slow MA into the output. */
   retCode = ma( startIdx, endIdx,
      inReal,
      optInSlowPeriod,
      optInMAType,
      outBegIdx, outNBElement,
      outReal );
   if( retCode != TA_SUCCESS )
   {
      free( tempBuffer );
      return retCode;
   }

   /* fastNb - *outNBElement == slowBeg - fastBeg (the fast MA has at least as
    * many outputs), so tempBuffer[i+offset] is the fast MA at the same bar as
    * outReal[i], with a non-negative index. An empty slow MA skips the loop.
    */
   offset = fastNb - *outNBElement;

   /* Calculate (fast MA)-(slow MA) in the output. */
   for( i=0; i < *outNBElement; i++ )
      outReal[i] = tempBuffer[i+offset] - outReal[i];

   free( tempBuffer );

   return TA_SUCCESS;
}
