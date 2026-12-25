/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  DM       Drew McCormack (http://www.trade-strategist.com)
 *  MF       Mario Fortier
 *  DX       Dex Hunter (https://github.com/dexhunter)
 *  KL       Kevin Lin
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  281206 DM    Initial Implementation
 *  010606 MF    Abstract local arrays. Detect divide by zero.
 *  073126 DX    Evaluate each bar's terms once via a CIRCBUF ring (PR #154).
 *  082326 MF,CC Fix #253. Recognize an empty window by counting bars, so the
 *               divides are guarded exactly instead of against the fixed
 *               TA_IS_ZERO band -- which zeroed the oscillator for any
 *               instrument quoted small enough to fall under it.
 *  102326 MF,CC #554 branch-free zero run, rare reset.
 *  102426 MF,CC #554 zero-run test on the true range itself.
 *  110926 KL    #588 rebuild a total that comes out negative.
 *  111026 MF,CC #588 only a negative a-total can turn the output negative;
 *               skip the rebuild while a close below its low keeps it so.
 *  111126 MF,CC #588 test after the retiring subtraction, past the output;
 *               skip all work on a fully flat window.
 *  122426 MF,CC #763. An empty window counts as the neutral 0.5, not 0.
 */

   /**
    * Number of leading input bars {@link Core#ultosc} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod1 Bars for one averaging window (default 7; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod2 Bars for another averaging window (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod3 Bars for another averaging window (default 28;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int ultoscLookback( int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3 )
   {
      if( optInTimePeriod1 == Integer.MIN_VALUE ) {
         optInTimePeriod1 = 7;
      } else if( optInTimePeriod1 < 1 || optInTimePeriod1 > 100000 ) {
         return -1;
      }
      if( optInTimePeriod2 == Integer.MIN_VALUE ) {
         optInTimePeriod2 = 14;
      } else if( optInTimePeriod2 < 1 || optInTimePeriod2 > 100000 ) {
         return -1;
      }
      if( optInTimePeriod3 == Integer.MIN_VALUE ) {
         optInTimePeriod3 = 28;
      } else if( optInTimePeriod3 < 1 || optInTimePeriod3 > 100000 ) {
         return -1;
      }
      int maxPeriod;
      /* Lookback for the Ultimate Oscillator is the lookback of the SMA with the longest
       * time period, plus 1 for the True Range.
       */
      maxPeriod = Math.max(Math.max(optInTimePeriod1, optInTimePeriod2), optInTimePeriod3);
      return smaLookback(maxPeriod) + 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ultosc}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod1 Bars for one averaging window (default 7; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod2 Bars for another averaging window (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod3 Bars for another averaging window (default 28;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int ultoscDisplayShift( int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3, int outputIdx )
   {
      if( ultoscLookback( optInTimePeriod1, optInTimePeriod2, optInTimePeriod3 ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode ultoscImpl( int startIdx,
                       int endIdx,
                       double inHigh[],
                       double inLow[],
                       double inClose[],
                       int optInTimePeriod1,
                       int optInTimePeriod2,
                       int optInTimePeriod3,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      double a1Total;
      double b1Total;
      double a2Total;
      double b2Total;
      double a3Total;
      double b3Total;
      double trueLow;
      double trueRange;
      double closeMinusTrueLow;
      double tempDouble;
      double output;
      double tempHT;
      double tempLT;
      double tempCY;
      double lowest;
      int lookbackTotal;
      int longestPeriod;
      int longestIndex;
      int i;
      int j;
      int today;
      int outIdx;
      int negSlot;
      int trailingPos1;
      int trailingPos2;
      int trailingPos3;
      int nullRun;
      int live;
      int[] usedFlag = new int[3];
      int[] periods = new int[3];
      int[] sortedPeriods = new int[3];
      double[] term_closeMinusTrueLow;
      double[] term_trueRange;
      int term_Idx = 0;
      int maxIdx_term;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod1 == Integer.MIN_VALUE ) {
         optInTimePeriod1 = 7;
      } else if( optInTimePeriod1 < 1 || optInTimePeriod1 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod2 == Integer.MIN_VALUE ) {
         optInTimePeriod2 = 14;
      } else if( optInTimePeriod2 < 1 || optInTimePeriod2 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod3 == Integer.MIN_VALUE ) {
         optInTimePeriod3 = 28;
      } else if( optInTimePeriod3 < 1 || optInTimePeriod3 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      /* The two per-bar terms the three moving sums are built from. Both are a
       * pure function of the bar, so each bar is evaluated once on entry and read
       * back when it leaves each of the three windows.
       */
      /* Keep each a-total declared beside its b-total, not beside the next
       * a-total: the stream state takes this order, and a1 beside a2 lets gcc
       * load the pair in one read that straddles the two stores the previous
       * update made, a store-forwarding stall on every update.
       */
      /* One entry per bar of the longest window. Stays on the stack for every
       * period up to 32, which covers the 7/14/28 default.
       */
      /* Id, Type, Static Size */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      /* Ensure that the time periods are ordered from shortest to longest.
       * Sort.
       */
      periods[0] = optInTimePeriod1;
      periods[1] = optInTimePeriod2;
      periods[2] = optInTimePeriod3;
      usedFlag[0] = 0;
      usedFlag[1] = 0;
      usedFlag[2] = 0;
      for( i = 0; i < 3; i += 1 ) {
         longestPeriod = 0;
         longestIndex = 0;
         for( j = 0; j < 3; j += 1 ) {
            if( usedFlag[j] == 0 && periods[j] > longestPeriod ) {
               longestPeriod = periods[j];
               longestIndex = j;
            }
         }
         usedFlag[longestIndex] = 1;
         sortedPeriods[i] = longestPeriod;
      }
      optInTimePeriod1 = sortedPeriods[2];
      optInTimePeriod2 = sortedPeriods[1];
      optInTimePeriod3 = sortedPeriods[0];
      /* Adjust startIdx for lookback period. */
      lookbackTotal = ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod3 < 1 ) return RetCode.INTERNAL_ERROR;
      term_closeMinusTrueLow = new double[optInTimePeriod3];
      term_trueRange = new double[optInTimePeriod3];
      maxIdx_term = (optInTimePeriod3)-1;
      term_Idx = 0;
      /* Prime running totals used in moving averages.
       *
       * One pass over the longest warm-up window replaces three overlapping
       * passes. A bar inside the shorter windows is added to those totals as it
       * is reached, so every total still accumulates exactly the same bars in
       * exactly the same ascending order as three separate loops did.
       */
      a1Total = 0;
      b1Total = 0;
      a2Total = 0;
      b2Total = 0;
      a3Total = 0;
      b3Total = 0;
      /* Consecutive bars that put nothing into the windows, counted so that an
       * empty window can be recognized exactly (the shape #244 needed for MFI).
       * The running totals cannot answer that question themselves: they are
       * maintained by add-then-subtract, so once a window empties they hold
       * rounding residue of arbitrary sign rather than zero, and v0.6.4 divides
       * one residue by another there -- it returns -92.9 for an oscillator
       * documented to run 0..100. Both of a bar's terms have to be zero for it to
       * count, which for valid bars is one condition (a zero true range means
       * H == L == the previous close, which leaves the close on the true low).
       * Reseeding on the count is what lets the divides below be guarded exactly
       * rather than against a fixed band -- a true range carries the quote unit,
       * so the band they used to carry zeroed the oscillator for any instrument
       * quoted below it (issue #253).
       */
      nullRun = 0;
      for( i = startIdx - optInTimePeriod3 + 1; i < startIdx; i += 1 ) {
         tempLT = inLow[i];
         tempHT = inHigh[i];
         tempCY = inClose[i - 1];
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = inClose[i] - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
         term_trueRange[term_Idx] = trueRange;
         term_Idx++;
         if( term_Idx > maxIdx_term ) { term_Idx = 0; }
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         if( i >= startIdx - optInTimePeriod1 + 1 ) {
            a1Total += closeMinusTrueLow;
            b1Total += trueRange;
         }
         if( i >= startIdx - optInTimePeriod2 + 1 ) {
            a2Total += closeMinusTrueLow;
            b2Total += trueRange;
         }
         a3Total += closeMinusTrueLow;
         b3Total += trueRange;
      }
      /* Calculate oscillator */
      today = startIdx;
      outIdx = 0;
      /* The warm-up wrote optInTimePeriod3-1 bars, so term_Idx is the slot for
       * `today` and, once advanced past it, the slot of the bar leaving the
       * longest window. The two shorter windows trail it by a fixed offset.
       */
      trailingPos1 = term_Idx + optInTimePeriod3 - optInTimePeriod1 + 1;
      if( trailingPos1 >= optInTimePeriod3 ) {
         trailingPos1 -= optInTimePeriod3;
      }
      trailingPos2 = term_Idx + optInTimePeriod3 - optInTimePeriod2 + 1;
      if( trailingPos2 >= optInTimePeriod3 ) {
         trailingPos2 -= optInTimePeriod3;
      }
      trailingPos3 = term_Idx + 1;
      if( trailingPos3 >= optInTimePeriod3 ) {
         trailingPos3 = 0;
      }
      negSlot = 0;
      while( today <= endIdx ) {
         /* Add on today's terms */
         tempLT = inLow[today];
         tempHT = inHigh[today];
         tempCY = inClose[today - 1];
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = inClose[today] - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
         term_trueRange[term_Idx] = trueRange;
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         /* Once a whole window of no-contribution bars has gone by, every slot it
          * spans is 0.0, so its totals are known to be exactly zero and the
          * residue can be dropped. The periods are sorted shortest-first, so a
          * run long enough for a longer window is long enough for every shorter
          * one. A run as long as the longest window skips the adds, the output
          * and the retire, which would only add and remove zeros: held prices
          * take this path on most bars.
          */
         if( nullRun >= optInTimePeriod3 ) {
            nullRun = optInTimePeriod3;
            a1Total = 0.0;
            b1Total = 0.0;
            a2Total = 0.0;
            b2Total = 0.0;
            a3Total = 0.0;
            b3Total = 0.0;
            output = 3.5;
         } else {
            a1Total += closeMinusTrueLow;
            a2Total += closeMinusTrueLow;
            a3Total += closeMinusTrueLow;
            b1Total += trueRange;
            b2Total += trueRange;
            b3Total += trueRange;
            if( nullRun >= optInTimePeriod1 ) {
               a1Total = 0.0;
               b1Total = 0.0;
               if( nullRun >= optInTimePeriod2 ) {
                  a2Total = 0.0;
                  b2Total = 0.0;
               }
            }
            /* Calculate the oscillator value for today. A window with no true range
             * is 0/0 and counts as the neutral 0.5; the reseed above makes its total
             * exactly zero.
             */
            output = 0.0;
            if( b1Total <= 0.0 ) {
               output += 2.0;
            } else {
               output += 4.0 * (a1Total / b1Total);
            }
            if( b2Total <= 0.0 ) {
               output += 1.0;
            } else {
               output += 2.0 * (a2Total / b2Total);
            }
            if( b3Total <= 0.0 ) {
               output += 0.5;
            } else {
               output += a3Total / b3Total;
            }
            a1Total -= term_closeMinusTrueLow[trailingPos1];
            b1Total -= term_trueRange[trailingPos1];
            a2Total -= term_closeMinusTrueLow[trailingPos2];
            b2Total -= term_trueRange[trailingPos2];
            a3Total -= term_closeMinusTrueLow[trailingPos3];
            b3Total -= term_trueRange[trailingPos3];
         }
         trailingPos1 += 1;
         if( trailingPos1 >= optInTimePeriod3 ) {
            trailingPos1 = 0;
         }
         trailingPos2 += 1;
         if( trailingPos2 >= optInTimePeriod3 ) {
            trailingPos2 = 0;
         }
         term_Idx = trailingPos3;
         trailingPos3 += 1;
         if( trailingPos3 >= optInTimePeriod3 ) {
            trailingPos3 = 0;
         }
         /* Store only after this bar's last input read: the output array may be
          * one of the input arrays.
          */
         outReal[outIdx] = 100.0 * (output / 7.0);
         /* On well-formed bars every term is non-negative, so a total below zero
          * is the residue a term far larger than the rest of its window left
          * when it retired. Tested here, on the totals the next bar adds to, and
          * not before the output: a non-negative total plus a non-negative term
          * stays non-negative, and after the output nothing a peek returns
          * depends on it. The rebuild sums each window's retained terms oldest
          * first, the state a call starting at the next bar primes.
          * Only the a-totals are tested: a negative b-total fails its division
          * gate. A close below its low makes an a-term, and so a total,
          * genuinely negative, and rebuilding it would run on every bar: negSlot
          * remembers the newest negative term the last rebuild saw, and the
          * rebuild is skipped while that retained slot still holds a negative
          * term, which puts a close below its low in the next output's window.
          * One compare of the smallest a-total, not three: a chain of three
          * compiles to straight-line selects in Rust. The windows are nested,
          * so a1 <= a2 <= a3 and either select stays predictable should a
          * compiler emit it as a branch.
          */
         lowest = (a1Total < a2Total) ? a1Total : a2Total;
         lowest = (a3Total < lowest) ? a3Total : lowest;
         if( (lowest < 0.0) && (negSlot == term_Idx || term_closeMinusTrueLow[negSlot] >= 0.0) ) {
            a1Total = 0.0;
            b1Total = 0.0;
            a2Total = 0.0;
            b2Total = 0.0;
            a3Total = 0.0;
            b3Total = 0.0;
            for( i = 1; i < optInTimePeriod3; i += 1 ) {
               j = term_Idx + i;
               if( j >= optInTimePeriod3 ) {
                  j -= optInTimePeriod3;
               }
               if( i > optInTimePeriod3 - optInTimePeriod1 ) {
                  a1Total += term_closeMinusTrueLow[j];
                  b1Total += term_trueRange[j];
               }
               if( i > optInTimePeriod3 - optInTimePeriod2 ) {
                  a2Total += term_closeMinusTrueLow[j];
                  b2Total += term_trueRange[j];
               }
               a3Total += term_closeMinusTrueLow[j];
               b3Total += term_trueRange[j];
               if( term_closeMinusTrueLow[j] < 0.0 ) {
                  negSlot = j;
               }
            }
         }
         /* Increment indexes */
         outIdx += 1;
         today += 1;
      }
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode ultoscImpl( int startIdx,
                       int endIdx,
                       float inHigh[],
                       float inLow[],
                       float inClose[],
                       int optInTimePeriod1,
                       int optInTimePeriod2,
                       int optInTimePeriod3,
                       MInteger outBegIdx,
                       MInteger outNBElement,
                       double outReal[] )
   {
      double a1Total;
      double b1Total;
      double a2Total;
      double b2Total;
      double a3Total;
      double b3Total;
      double trueLow;
      double trueRange;
      double closeMinusTrueLow;
      double tempDouble;
      double output;
      double tempHT;
      double tempLT;
      double tempCY;
      double lowest;
      int lookbackTotal;
      int longestPeriod;
      int longestIndex;
      int i;
      int j;
      int today;
      int outIdx;
      int negSlot;
      int trailingPos1;
      int trailingPos2;
      int trailingPos3;
      int nullRun;
      int live;
      int[] usedFlag = new int[3];
      int[] periods = new int[3];
      int[] sortedPeriods = new int[3];
      double[] term_closeMinusTrueLow;
      double[] term_trueRange;
      int term_Idx = 0;
      int maxIdx_term;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod1 == Integer.MIN_VALUE ) {
         optInTimePeriod1 = 7;
      } else if( optInTimePeriod1 < 1 || optInTimePeriod1 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod2 == Integer.MIN_VALUE ) {
         optInTimePeriod2 = 14;
      } else if( optInTimePeriod2 < 1 || optInTimePeriod2 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod3 == Integer.MIN_VALUE ) {
         optInTimePeriod3 = 28;
      } else if( optInTimePeriod3 < 1 || optInTimePeriod3 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      periods[0] = optInTimePeriod1;
      periods[1] = optInTimePeriod2;
      periods[2] = optInTimePeriod3;
      usedFlag[0] = 0;
      usedFlag[1] = 0;
      usedFlag[2] = 0;
      for( i = 0; i < 3; i += 1 ) {
         longestPeriod = 0;
         longestIndex = 0;
         for( j = 0; j < 3; j += 1 ) {
            if( usedFlag[j] == 0 && periods[j] > longestPeriod ) {
               longestPeriod = periods[j];
               longestIndex = j;
            }
         }
         usedFlag[longestIndex] = 1;
         sortedPeriods[i] = longestPeriod;
      }
      optInTimePeriod1 = sortedPeriods[2];
      optInTimePeriod2 = sortedPeriods[1];
      optInTimePeriod3 = sortedPeriods[0];
      lookbackTotal = ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod3 < 1 ) return RetCode.INTERNAL_ERROR;
      term_closeMinusTrueLow = new double[optInTimePeriod3];
      term_trueRange = new double[optInTimePeriod3];
      maxIdx_term = (optInTimePeriod3)-1;
      term_Idx = 0;
      a1Total = 0;
      b1Total = 0;
      a2Total = 0;
      b2Total = 0;
      a3Total = 0;
      b3Total = 0;
      nullRun = 0;
      for( i = startIdx - optInTimePeriod3 + 1; i < startIdx; i += 1 ) {
         tempLT = (double)inLow[i];
         tempHT = (double)inHigh[i];
         tempCY = (double)inClose[i - 1];
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = (double)inClose[i] - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
         term_trueRange[term_Idx] = trueRange;
         term_Idx++;
         if( term_Idx > maxIdx_term ) { term_Idx = 0; }
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         if( i >= startIdx - optInTimePeriod1 + 1 ) {
            a1Total += closeMinusTrueLow;
            b1Total += trueRange;
         }
         if( i >= startIdx - optInTimePeriod2 + 1 ) {
            a2Total += closeMinusTrueLow;
            b2Total += trueRange;
         }
         a3Total += closeMinusTrueLow;
         b3Total += trueRange;
      }
      today = startIdx;
      outIdx = 0;
      trailingPos1 = term_Idx + optInTimePeriod3 - optInTimePeriod1 + 1;
      if( trailingPos1 >= optInTimePeriod3 ) {
         trailingPos1 -= optInTimePeriod3;
      }
      trailingPos2 = term_Idx + optInTimePeriod3 - optInTimePeriod2 + 1;
      if( trailingPos2 >= optInTimePeriod3 ) {
         trailingPos2 -= optInTimePeriod3;
      }
      trailingPos3 = term_Idx + 1;
      if( trailingPos3 >= optInTimePeriod3 ) {
         trailingPos3 = 0;
      }
      negSlot = 0;
      while( today <= endIdx ) {
         tempLT = (double)inLow[today];
         tempHT = (double)inHigh[today];
         tempCY = (double)inClose[today - 1];
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = (double)inClose[today] - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
         term_trueRange[term_Idx] = trueRange;
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         if( nullRun >= optInTimePeriod3 ) {
            nullRun = optInTimePeriod3;
            a1Total = 0.0;
            b1Total = 0.0;
            a2Total = 0.0;
            b2Total = 0.0;
            a3Total = 0.0;
            b3Total = 0.0;
            output = 3.5;
         } else {
            a1Total += closeMinusTrueLow;
            a2Total += closeMinusTrueLow;
            a3Total += closeMinusTrueLow;
            b1Total += trueRange;
            b2Total += trueRange;
            b3Total += trueRange;
            if( nullRun >= optInTimePeriod1 ) {
               a1Total = 0.0;
               b1Total = 0.0;
               if( nullRun >= optInTimePeriod2 ) {
                  a2Total = 0.0;
                  b2Total = 0.0;
               }
            }
            output = 0.0;
            if( b1Total <= 0.0 ) {
               output += 2.0;
            } else {
               output += 4.0 * (a1Total / b1Total);
            }
            if( b2Total <= 0.0 ) {
               output += 1.0;
            } else {
               output += 2.0 * (a2Total / b2Total);
            }
            if( b3Total <= 0.0 ) {
               output += 0.5;
            } else {
               output += a3Total / b3Total;
            }
            a1Total -= term_closeMinusTrueLow[trailingPos1];
            b1Total -= term_trueRange[trailingPos1];
            a2Total -= term_closeMinusTrueLow[trailingPos2];
            b2Total -= term_trueRange[trailingPos2];
            a3Total -= term_closeMinusTrueLow[trailingPos3];
            b3Total -= term_trueRange[trailingPos3];
         }
         trailingPos1 += 1;
         if( trailingPos1 >= optInTimePeriod3 ) {
            trailingPos1 = 0;
         }
         trailingPos2 += 1;
         if( trailingPos2 >= optInTimePeriod3 ) {
            trailingPos2 = 0;
         }
         term_Idx = trailingPos3;
         trailingPos3 += 1;
         if( trailingPos3 >= optInTimePeriod3 ) {
            trailingPos3 = 0;
         }
         outReal[outIdx] = 100.0 * (output / 7.0);
         lowest = (a1Total < a2Total) ? a1Total : a2Total;
         lowest = (a3Total < lowest) ? a3Total : lowest;
         if( (lowest < 0.0) && (negSlot == term_Idx || term_closeMinusTrueLow[negSlot] >= 0.0) ) {
            a1Total = 0.0;
            b1Total = 0.0;
            a2Total = 0.0;
            b2Total = 0.0;
            a3Total = 0.0;
            b3Total = 0.0;
            for( i = 1; i < optInTimePeriod3; i += 1 ) {
               j = term_Idx + i;
               if( j >= optInTimePeriod3 ) {
                  j -= optInTimePeriod3;
               }
               if( i > optInTimePeriod3 - optInTimePeriod1 ) {
                  a1Total += term_closeMinusTrueLow[j];
                  b1Total += term_trueRange[j];
               }
               if( i > optInTimePeriod3 - optInTimePeriod2 ) {
                  a2Total += term_closeMinusTrueLow[j];
                  b2Total += term_trueRange[j];
               }
               a3Total += term_closeMinusTrueLow[j];
               b3Total += term_trueRange[j];
               if( term_closeMinusTrueLow[j] < 0.0 ) {
                  negSlot = j;
               }
            }
         }
         outIdx += 1;
         today += 1;
      }
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Ultimate Oscillator: momentum indicator combining
    * buying-pressure/true-range ratios over three time periods into one 0-100
    * weighted average. Blends short-, medium-, and long-term momentum to damp
    * single-period noise. Ranges 0-100; conventionally &gt;70 overbought,
    * &lt;30 oversold.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ultosc">ta-lib.org/functions/ultosc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The three periods are sorted internally, so the 4/2/1 weighting always applies to the shortest, middle, and longest period regardless of the order in which you pass them.</li>
    * <li>A period whose bars all have a zero true range makes its average 0/0; it counts as the neutral 0.5, with its usual weight. When the price stops moving, the oscillator therefore reaches 50 once the longest period holds only such bars. Up to 0.8.4 an empty period counted as 0, which pulled the result toward oversold.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#ultoscLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod1 Bars for one averaging window (default 7; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod2 Bars for another averaging window (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod3 Bars for another averaging window (default 28;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Ultimate Oscillator value. Must hold at least
    *        {@code endIdx - max(startIdx, ultoscLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#atr
    * @see Core#trange
    * @see Core#rsi
    */
   public OutRange ultosc( int startIdx,
                           int endIdx,
                           double inHigh[],
                           double inLow[],
                           double inClose[],
                           int optInTimePeriod1,
                           int optInTimePeriod2,
                           int optInTimePeriod3,
                           double outReal[] )
   {
      requireIndexRange("ULTOSC", startIdx, endIdx);
      int guardStart = clampedStart("ULTOSC", startIdx, ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ULTOSC", "inHigh", inHigh, guardInLen);
      requireLength("ULTOSC", "inLow", inLow, guardInLen);
      requireLength("ULTOSC", "inClose", inClose, guardInLen);
      requireLength("ULTOSC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = ultoscImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ULTOSC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Ultimate Oscillator: momentum indicator combining
    * buying-pressure/true-range ratios over three time periods into one 0-100
    * weighted average. Blends short-, medium-, and long-term momentum to damp
    * single-period noise. Ranges 0-100; conventionally &gt;70 overbought,
    * &lt;30 oversold.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ultosc">ta-lib.org/functions/ultosc</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The three periods are sorted internally, so the 4/2/1 weighting always applies to the shortest, middle, and longest period regardless of the order in which you pass them.</li>
    * <li>A period whose bars all have a zero true range makes its average 0/0; it counts as the neutral 0.5, with its usual weight. When the price stops moving, the oscillator therefore reaches 50 once the longest period holds only such bars. Up to 0.8.4 an empty period counted as 0, which pulled the result toward oversold.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#ultoscLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price of each bar.
    * @param inLow Low price of each bar.
    * @param inClose Close price of each bar.
    * @param optInTimePeriod1 Bars for one averaging window (default 7; range
    *        1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod2 Bars for another averaging window (default 14;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInTimePeriod3 Bars for another averaging window (default 28;
    *        range 1..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Ultimate Oscillator value. Must hold at least
    *        {@code endIdx - max(startIdx, ultoscLookback(...)) + 1} values, and never
    *        be empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#atr
    * @see Core#trange
    * @see Core#rsi
    */
   public OutRange ultosc( int startIdx,
                           int endIdx,
                           float inHigh[],
                           float inLow[],
                           float inClose[],
                           int optInTimePeriod1,
                           int optInTimePeriod2,
                           int optInTimePeriod3,
                           double outReal[] )
   {
      requireIndexRange("ULTOSC", startIdx, endIdx);
      int guardStart = clampedStart("ULTOSC", startIdx, ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ULTOSC", "inHigh", inHigh, guardInLen);
      requireLength("ULTOSC", "inLow", inLow, guardInLen);
      requireLength("ULTOSC", "inClose", inClose, guardInLen);
      requireLength("ULTOSC", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = ultoscImpl(startIdx, endIdx, inHigh, inLow, inClose, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ULTOSC", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ULTOSC stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ultosc} over the same series.
    * Open with {@link Core#ultoscOpen}; there is no close — the handle is
    * ordinary heap state, unreferenced handles are simply garbage-collected.
    * <p>Concurrency: a handle is single-writer — {@code update}, {@code peek},
    * {@code value} and {@code clone} must not race with an {@code update} on
    * the same handle. With no concurrent {@code update}, {@code peek}/
    * {@code value}/{@code clone} never write the stream and may be called
    * concurrently after safe publication. Independent streams (a
    * {@code clone()} result included) are fully independent.
    * <p>Not serializable by design: to checkpoint, retain the history and
    * re-open — the result is bit-identical by contract.
    */
   public static final class UltoscStream {
      private Core core;
      private int optInTimePeriod1;
      private int optInTimePeriod2;
      private int optInTimePeriod3;
      private double a1Total;
      private double b1Total;
      private double a2Total;
      private double b2Total;
      private double a3Total;
      private double b3Total;
      private int negSlot;
      private int trailingPos1;
      private int trailingPos2;
      private int trailingPos3;
      private int nullRun;
      private int term_Idx;
      private int maxIdx_term;
      private double lag1_inClose;
      private double[] cb_term_closeMinusTrueLow;
      private double[] cb_term_trueRange;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private UltoscStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ultosc} reports over the same bars: the
       * opener sets it to {@code (lookback, historyLen - lookback)}, every
       * accepted {@code update} adds one to the count — a rejected one
       * changes nothing, and neither does {@code peek} — and
       * {@code clone()} carries it verbatim. A plain
       * {@code open} hands back only the last value, a subset of this range,
       * because the caller chose not to take the fill.
       * <p>The last bar it can reach is {@link Core#INDEX_MAX}; past that
       * {@code update} and {@code advance} throw
       * {@link IndexOutOfBoundsException}.
       */
      public OutRange outRange() { return new OutRange(outRangeBegIdx, outRangeCount); }

      /**
       * Count one bar this stream was not fed: {@link #outRange()} advances
       * by one and nothing else moves — {@link #value()} keeps answering the previous
       * output, which is this bar's output too.
       * <p>For a bar the caller leaves out: one an {@code update} rejected
       * and that will not be re-fed, or a session with no print. Without it
       * two handles on one feed drift a bar apart when only one of them skips.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, the last one the batch tier
       * can address and the last this handle will count. {@code update}
       * throws the same there.
       */
      public void advance() {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("ULTOSC advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private UltoscStream( UltoscStream other ) {
         this.core = other.core;
         this.optInTimePeriod1 = other.optInTimePeriod1;
         this.optInTimePeriod2 = other.optInTimePeriod2;
         this.optInTimePeriod3 = other.optInTimePeriod3;
         this.a1Total = other.a1Total;
         this.b1Total = other.b1Total;
         this.a2Total = other.a2Total;
         this.b2Total = other.b2Total;
         this.a3Total = other.a3Total;
         this.b3Total = other.b3Total;
         this.negSlot = other.negSlot;
         this.trailingPos1 = other.trailingPos1;
         this.trailingPos2 = other.trailingPos2;
         this.trailingPos3 = other.trailingPos3;
         this.nullRun = other.nullRun;
         this.term_Idx = other.term_Idx;
         this.maxIdx_term = other.maxIdx_term;
         this.lag1_inClose = other.lag1_inClose;
         this.cb_term_closeMinusTrueLow = other.cb_term_closeMinusTrueLow.clone();
         this.cb_term_trueRange = other.cb_term_trueRange.clone();
         this.cur_outReal = other.cur_outReal;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.outRangeCount = other.outRangeCount;
      }

      /**
       * Commit one closed bar, returning the new current value.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value()} still answers the previous value. Re-feed the bar when a
       * corrected value arrives, or call {@link #advance()} to count it and
       * carry on; two handles on one feed drift a bar apart if neither
       * happens.
       * This is the one place the streaming tier is stricter than
       * the batch API, which computes on whatever it is given: a handle
       * retains its state, so a single non-finite bar would poison every
       * later value it produces.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, which no re-feed clears: the
       * handle has run out of index domain and only a shorter history can
       * start a new one.
       */
      public double update( double inHigh, double inLow, double inClose ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("ULTOSC update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("ULTOSC update", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         core.ultoscStepImpl(this, inHigh, inLow, inClose);
         this.outRangeCount++;
         return this.cur_outReal;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inHigh, double inLow, double inClose ) {
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) || !Double.isFinite(inClose) )
            throw nonFiniteBar("ULTOSC peek", !Double.isFinite(inHigh) ? "inHigh" : !Double.isFinite(inLow) ? "inLow" : "inClose");
         UltoscStream sp = this;
         double trueLow;
         double trueRange;
         double closeMinusTrueLow;
         double tempDouble;
         double output;
         double tempHT;
         double tempLT;
         double tempCY;
         int live;
         double a1Total = sp.a1Total;
         double a2Total = sp.a2Total;
         double a3Total = sp.a3Total;
         double b1Total = sp.b1Total;
         double b2Total = sp.b2Total;
         double b3Total = sp.b3Total;
         double cur_outReal;
         int nullRun = sp.nullRun;
         int term_Idx = sp.term_Idx;
         int trailingPos1 = sp.trailingPos1;
         int trailingPos2 = sp.trailingPos2;
         int trailingPos3 = sp.trailingPos3;
         int pkSlot0;
         double pkVal0;
         double pkVal1;
         /* Add on today's terms */
         tempLT = inLow;
         tempHT = inHigh;
         tempCY = sp.lag1_inClose;
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = inClose - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         pkSlot0 = term_Idx;
         pkVal0 = closeMinusTrueLow;
         pkVal1 = trueRange;
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         /* Once a whole window of no-contribution bars has gone by, every slot it
          * spans is 0.0, so its totals are known to be exactly zero and the
          * residue can be dropped. The periods are sorted shortest-first, so a
          * run long enough for a longer window is long enough for every shorter
          * one. A run as long as the longest window skips the adds, the output
          * and the retire, which would only add and remove zeros: held prices
          * take this path on most bars.
          */
         if( nullRun >= sp.optInTimePeriod3 ) {
            output = 3.5;
         } else {
            a1Total += closeMinusTrueLow;
            a2Total += closeMinusTrueLow;
            a3Total += closeMinusTrueLow;
            b1Total += trueRange;
            b2Total += trueRange;
            b3Total += trueRange;
            if( nullRun >= sp.optInTimePeriod1 ) {
               a1Total = 0.0;
               b1Total = 0.0;
               if( nullRun >= sp.optInTimePeriod2 ) {
                  a2Total = 0.0;
                  b2Total = 0.0;
               }
            }
            /* Calculate the oscillator value for today. A window with no true range
             * is 0/0 and counts as the neutral 0.5; the reseed above makes its total
             * exactly zero.
             */
            output = 0.0;
            if( b1Total <= 0.0 ) {
               output += 2.0;
            } else {
               output += 4.0 * (a1Total / b1Total);
            }
            if( b2Total <= 0.0 ) {
               output += 1.0;
            } else {
               output += 2.0 * (a2Total / b2Total);
            }
            if( b3Total <= 0.0 ) {
               output += 0.5;
            } else {
               output += a3Total / b3Total;
            }
            a1Total -= (trailingPos1 != pkSlot0) ? sp.cb_term_closeMinusTrueLow[trailingPos1] : pkVal0;
            b1Total -= (trailingPos1 != pkSlot0) ? sp.cb_term_trueRange[trailingPos1] : pkVal1;
            a2Total -= (trailingPos2 != pkSlot0) ? sp.cb_term_closeMinusTrueLow[trailingPos2] : pkVal0;
            b2Total -= (trailingPos2 != pkSlot0) ? sp.cb_term_trueRange[trailingPos2] : pkVal1;
            a3Total -= (trailingPos3 != pkSlot0) ? sp.cb_term_closeMinusTrueLow[trailingPos3] : pkVal0;
            b3Total -= (trailingPos3 != pkSlot0) ? sp.cb_term_trueRange[trailingPos3] : pkVal1;
         }
         trailingPos1 += 1;
         trailingPos2 += 1;
         trailingPos3 += 1;
         /* Store only after this bar's last input read: the output array may be
          * one of the input arrays.
          */
         cur_outReal = 100.0 * (output / 7.0);
         return cur_outReal;
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} returned.
       * A pure field read; {@code peek} does not change it.
       */
      public double value() {
         return this.cur_outReal;
      }

      /**
       * An independent fork of this stream: both evolve separately from here
       * on. Buffers are copied and sub-streams cloned recursively; the
       * {@link Core} reference is shared, since a {@code Core} is immutable
       * for a stream's lifetime.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public UltoscStream clone() {
         return new UltoscStream(this);
      }
   }
   private void ultoscStepImpl( UltoscStream sp, double inHigh, double inLow, double inClose )
   {
      double trueLow;
      double trueRange;
      double closeMinusTrueLow;
      double tempDouble;
      double output;
      double tempHT;
      double tempLT;
      double tempCY;
      double lowest;
      int i;
      int j;
      int live;
      /* Add on today's terms */
      tempLT = inLow;
      tempHT = inHigh;
      tempCY = sp.lag1_inClose;
      trueLow = Math.min(tempLT, tempCY);
      closeMinusTrueLow = inClose - trueLow;
      trueRange = tempHT - tempLT;
      tempDouble = Math.abs(tempCY - tempHT);
      if( tempDouble > trueRange ) {
         trueRange = tempDouble;
      }
      tempDouble = Math.abs(tempCY - tempLT);
      if( tempDouble > trueRange ) {
         trueRange = tempDouble;
      }
      sp.cb_term_closeMinusTrueLow[sp.term_Idx] = closeMinusTrueLow;
      sp.cb_term_trueRange[sp.term_Idx] = trueRange;
      live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
      sp.nullRun = (sp.nullRun + 1) & (live - 1);
      /* Once a whole window of no-contribution bars has gone by, every slot it
       * spans is 0.0, so its totals are known to be exactly zero and the
       * residue can be dropped. The periods are sorted shortest-first, so a
       * run long enough for a longer window is long enough for every shorter
       * one. A run as long as the longest window skips the adds, the output
       * and the retire, which would only add and remove zeros: held prices
       * take this path on most bars.
       */
      if( sp.nullRun >= sp.optInTimePeriod3 ) {
         sp.nullRun = sp.optInTimePeriod3;
         sp.a1Total = 0.0;
         sp.b1Total = 0.0;
         sp.a2Total = 0.0;
         sp.b2Total = 0.0;
         sp.a3Total = 0.0;
         sp.b3Total = 0.0;
         output = 3.5;
      } else {
         sp.a1Total += closeMinusTrueLow;
         sp.a2Total += closeMinusTrueLow;
         sp.a3Total += closeMinusTrueLow;
         sp.b1Total += trueRange;
         sp.b2Total += trueRange;
         sp.b3Total += trueRange;
         if( sp.nullRun >= sp.optInTimePeriod1 ) {
            sp.a1Total = 0.0;
            sp.b1Total = 0.0;
            if( sp.nullRun >= sp.optInTimePeriod2 ) {
               sp.a2Total = 0.0;
               sp.b2Total = 0.0;
            }
         }
         /* Calculate the oscillator value for today. A window with no true range
          * is 0/0 and counts as the neutral 0.5; the reseed above makes its total
          * exactly zero.
          */
         output = 0.0;
         if( sp.b1Total <= 0.0 ) {
            output += 2.0;
         } else {
            output += 4.0 * (sp.a1Total / sp.b1Total);
         }
         if( sp.b2Total <= 0.0 ) {
            output += 1.0;
         } else {
            output += 2.0 * (sp.a2Total / sp.b2Total);
         }
         if( sp.b3Total <= 0.0 ) {
            output += 0.5;
         } else {
            output += sp.a3Total / sp.b3Total;
         }
         sp.a1Total -= sp.cb_term_closeMinusTrueLow[sp.trailingPos1];
         sp.b1Total -= sp.cb_term_trueRange[sp.trailingPos1];
         sp.a2Total -= sp.cb_term_closeMinusTrueLow[sp.trailingPos2];
         sp.b2Total -= sp.cb_term_trueRange[sp.trailingPos2];
         sp.a3Total -= sp.cb_term_closeMinusTrueLow[sp.trailingPos3];
         sp.b3Total -= sp.cb_term_trueRange[sp.trailingPos3];
      }
      sp.trailingPos1 += 1;
      if( sp.trailingPos1 >= sp.optInTimePeriod3 ) {
         sp.trailingPos1 = 0;
      }
      sp.trailingPos2 += 1;
      if( sp.trailingPos2 >= sp.optInTimePeriod3 ) {
         sp.trailingPos2 = 0;
      }
      sp.term_Idx = sp.trailingPos3;
      sp.trailingPos3 += 1;
      if( sp.trailingPos3 >= sp.optInTimePeriod3 ) {
         sp.trailingPos3 = 0;
      }
      /* Store only after this bar's last input read: the output array may be
       * one of the input arrays.
       */
      sp.cur_outReal = 100.0 * (output / 7.0);
      /* On well-formed bars every term is non-negative, so a total below zero
       * is the residue a term far larger than the rest of its window left
       * when it retired. Tested here, on the totals the next bar adds to, and
       * not before the output: a non-negative total plus a non-negative term
       * stays non-negative, and after the output nothing a peek returns
       * depends on it. The rebuild sums each window's retained terms oldest
       * first, the state a call starting at the next bar primes.
       * Only the a-totals are tested: a negative b-total fails its division
       * gate. A close below its low makes an a-term, and so a total,
       * genuinely negative, and rebuilding it would run on every bar: negSlot
       * remembers the newest negative term the last rebuild saw, and the
       * rebuild is skipped while that retained slot still holds a negative
       * term, which puts a close below its low in the next output's window.
       * One compare of the smallest a-total, not three: a chain of three
       * compiles to straight-line selects in Rust. The windows are nested,
       * so a1 <= a2 <= a3 and either select stays predictable should a
       * compiler emit it as a branch.
       */
      lowest = (sp.a1Total < sp.a2Total) ? sp.a1Total : sp.a2Total;
      lowest = (sp.a3Total < lowest) ? sp.a3Total : lowest;
      if( (lowest < 0.0) && (sp.negSlot == sp.term_Idx || sp.cb_term_closeMinusTrueLow[sp.negSlot] >= 0.0) ) {
         sp.a1Total = 0.0;
         sp.b1Total = 0.0;
         sp.a2Total = 0.0;
         sp.b2Total = 0.0;
         sp.a3Total = 0.0;
         sp.b3Total = 0.0;
         for( i = 1; i < sp.optInTimePeriod3; i += 1 ) {
            j = sp.term_Idx + i;
            if( j >= sp.optInTimePeriod3 ) {
               j -= sp.optInTimePeriod3;
            }
            if( i > sp.optInTimePeriod3 - sp.optInTimePeriod1 ) {
               sp.a1Total += sp.cb_term_closeMinusTrueLow[j];
               sp.b1Total += sp.cb_term_trueRange[j];
            }
            if( i > sp.optInTimePeriod3 - sp.optInTimePeriod2 ) {
               sp.a2Total += sp.cb_term_closeMinusTrueLow[j];
               sp.b2Total += sp.cb_term_trueRange[j];
            }
            sp.a3Total += sp.cb_term_closeMinusTrueLow[j];
            sp.b3Total += sp.cb_term_trueRange[j];
            if( sp.cb_term_closeMinusTrueLow[j] < 0.0 ) {
               sp.negSlot = j;
            }
         }
      }
      /* Increment indexes */
      sp.lag1_inClose = inClose;
   }
   private RetCode ultoscOpenImpl( UltoscStream sp, double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double a1Total;
      double b1Total;
      double a2Total;
      double b2Total;
      double a3Total;
      double b3Total;
      double trueLow = 0;
      double trueRange = 0;
      double closeMinusTrueLow = 0;
      double tempDouble = 0;
      double output = 0;
      double tempHT = 0;
      double tempLT = 0;
      double tempCY = 0;
      double lowest = 0;
      int lookbackTotal;
      int longestPeriod = 0;
      int longestIndex = 0;
      int i;
      int j = 0;
      int today;
      int outIdx;
      int negSlot;
      int trailingPos1;
      int trailingPos2;
      int trailingPos3;
      int nullRun;
      int live = 0;
      int[] usedFlag = new int[3];
      int[] periods = new int[3];
      int[] sortedPeriods = new int[3];
      double[] term_closeMinusTrueLow;
      double[] term_trueRange;
      int term_Idx = 0;
      int maxIdx_term = 0;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length || inClose.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod1 == Integer.MIN_VALUE ) {
         optInTimePeriod1 = 7;
      } else if( optInTimePeriod1 < 1 || optInTimePeriod1 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod2 == Integer.MIN_VALUE ) {
         optInTimePeriod2 = 14;
      } else if( optInTimePeriod2 < 1 || optInTimePeriod2 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInTimePeriod3 == Integer.MIN_VALUE ) {
         optInTimePeriod3 = 28;
      } else if( optInTimePeriod3 < 1 || optInTimePeriod3 > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* The two per-bar terms the three moving sums are built from. Both are a
       * pure function of the bar, so each bar is evaluated once on entry and read
       * back when it leaves each of the three windows.
       */
      /* Keep each a-total declared beside its b-total, not beside the next
       * a-total: the stream state takes this order, and a1 beside a2 lets gcc
       * load the pair in one read that straddles the two stores the previous
       * update made, a store-forwarding stall on every update.
       */
      /* One entry per bar of the longest window. Stays on the stack for every
       * period up to 32, which covers the 7/14/28 default.
       */
      /* Id, Type, Static Size */
      outBegIdx.value = 0;
      outNBElement.value = 0;
      /* Ensure that the time periods are ordered from shortest to longest.
       * Sort.
       */
      periods[0] = optInTimePeriod1;
      periods[1] = optInTimePeriod2;
      periods[2] = optInTimePeriod3;
      usedFlag[0] = 0;
      usedFlag[1] = 0;
      usedFlag[2] = 0;
      for( i = 0; i < 3; i += 1 ) {
         longestPeriod = 0;
         longestIndex = 0;
         for( j = 0; j < 3; j += 1 ) {
            if( usedFlag[j] == 0 && periods[j] > longestPeriod ) {
               longestPeriod = periods[j];
               longestIndex = j;
            }
         }
         usedFlag[longestIndex] = 1;
         sortedPeriods[i] = longestPeriod;
      }
      optInTimePeriod1 = sortedPeriods[2];
      optInTimePeriod2 = sortedPeriods[1];
      optInTimePeriod3 = sortedPeriods[0];
      /* Adjust startIdx for lookback period. */
      lookbackTotal = ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInTimePeriod3 < 1 ) return RetCode.INTERNAL_ERROR;
      term_closeMinusTrueLow = new double[optInTimePeriod3];
      term_trueRange = new double[optInTimePeriod3];
      maxIdx_term = (optInTimePeriod3)-1;
      term_Idx = 0;
      /* Prime running totals used in moving averages.
       *
       * One pass over the longest warm-up window replaces three overlapping
       * passes. A bar inside the shorter windows is added to those totals as it
       * is reached, so every total still accumulates exactly the same bars in
       * exactly the same ascending order as three separate loops did.
       */
      a1Total = 0;
      b1Total = 0;
      a2Total = 0;
      b2Total = 0;
      a3Total = 0;
      b3Total = 0;
      /* Consecutive bars that put nothing into the windows, counted so that an
       * empty window can be recognized exactly (the shape #244 needed for MFI).
       * The running totals cannot answer that question themselves: they are
       * maintained by add-then-subtract, so once a window empties they hold
       * rounding residue of arbitrary sign rather than zero, and v0.6.4 divides
       * one residue by another there -- it returns -92.9 for an oscillator
       * documented to run 0..100. Both of a bar's terms have to be zero for it to
       * count, which for valid bars is one condition (a zero true range means
       * H == L == the previous close, which leaves the close on the true low).
       * Reseeding on the count is what lets the divides below be guarded exactly
       * rather than against a fixed band -- a true range carries the quote unit,
       * so the band they used to carry zeroed the oscillator for any instrument
       * quoted below it (issue #253).
       */
      nullRun = 0;
      for( i = startIdx - optInTimePeriod3 + 1; i < startIdx; i += 1 ) {
         tempLT = inLow[i];
         tempHT = inHigh[i];
         tempCY = inClose[i - 1];
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = inClose[i] - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
         term_trueRange[term_Idx] = trueRange;
         term_Idx++;
         if( term_Idx > maxIdx_term ) { term_Idx = 0; }
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         if( i >= startIdx - optInTimePeriod1 + 1 ) {
            a1Total += closeMinusTrueLow;
            b1Total += trueRange;
         }
         if( i >= startIdx - optInTimePeriod2 + 1 ) {
            a2Total += closeMinusTrueLow;
            b2Total += trueRange;
         }
         a3Total += closeMinusTrueLow;
         b3Total += trueRange;
      }
      /* Calculate oscillator */
      today = startIdx;
      outIdx = 0;
      /* The warm-up wrote optInTimePeriod3-1 bars, so term_Idx is the slot for
       * `today` and, once advanced past it, the slot of the bar leaving the
       * longest window. The two shorter windows trail it by a fixed offset.
       */
      trailingPos1 = term_Idx + optInTimePeriod3 - optInTimePeriod1 + 1;
      if( trailingPos1 >= optInTimePeriod3 ) {
         trailingPos1 -= optInTimePeriod3;
      }
      trailingPos2 = term_Idx + optInTimePeriod3 - optInTimePeriod2 + 1;
      if( trailingPos2 >= optInTimePeriod3 ) {
         trailingPos2 -= optInTimePeriod3;
      }
      trailingPos3 = term_Idx + 1;
      if( trailingPos3 >= optInTimePeriod3 ) {
         trailingPos3 = 0;
      }
      negSlot = 0;
      while( today <= endIdx ) {
         /* Add on today's terms */
         tempLT = inLow[today];
         tempHT = inHigh[today];
         tempCY = inClose[today - 1];
         trueLow = Math.min(tempLT, tempCY);
         closeMinusTrueLow = inClose[today] - trueLow;
         trueRange = tempHT - tempLT;
         tempDouble = Math.abs(tempCY - tempHT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         tempDouble = Math.abs(tempCY - tempLT);
         if( tempDouble > trueRange ) {
            trueRange = tempDouble;
         }
         term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
         term_trueRange[term_Idx] = trueRange;
         live = (trueRange + Math.abs(closeMinusTrueLow) <= 0.0) ? 0 : 1;
         nullRun = (nullRun + 1) & (live - 1);
         /* Once a whole window of no-contribution bars has gone by, every slot it
          * spans is 0.0, so its totals are known to be exactly zero and the
          * residue can be dropped. The periods are sorted shortest-first, so a
          * run long enough for a longer window is long enough for every shorter
          * one. A run as long as the longest window skips the adds, the output
          * and the retire, which would only add and remove zeros: held prices
          * take this path on most bars.
          */
         if( nullRun >= optInTimePeriod3 ) {
            nullRun = optInTimePeriod3;
            a1Total = 0.0;
            b1Total = 0.0;
            a2Total = 0.0;
            b2Total = 0.0;
            a3Total = 0.0;
            b3Total = 0.0;
            output = 3.5;
         } else {
            a1Total += closeMinusTrueLow;
            a2Total += closeMinusTrueLow;
            a3Total += closeMinusTrueLow;
            b1Total += trueRange;
            b2Total += trueRange;
            b3Total += trueRange;
            if( nullRun >= optInTimePeriod1 ) {
               a1Total = 0.0;
               b1Total = 0.0;
               if( nullRun >= optInTimePeriod2 ) {
                  a2Total = 0.0;
                  b2Total = 0.0;
               }
            }
            /* Calculate the oscillator value for today. A window with no true range
             * is 0/0 and counts as the neutral 0.5; the reseed above makes its total
             * exactly zero.
             */
            output = 0.0;
            if( b1Total <= 0.0 ) {
               output += 2.0;
            } else {
               output += 4.0 * (a1Total / b1Total);
            }
            if( b2Total <= 0.0 ) {
               output += 1.0;
            } else {
               output += 2.0 * (a2Total / b2Total);
            }
            if( b3Total <= 0.0 ) {
               output += 0.5;
            } else {
               output += a3Total / b3Total;
            }
            a1Total -= term_closeMinusTrueLow[trailingPos1];
            b1Total -= term_trueRange[trailingPos1];
            a2Total -= term_closeMinusTrueLow[trailingPos2];
            b2Total -= term_trueRange[trailingPos2];
            a3Total -= term_closeMinusTrueLow[trailingPos3];
            b3Total -= term_trueRange[trailingPos3];
         }
         trailingPos1 += 1;
         if( trailingPos1 >= optInTimePeriod3 ) {
            trailingPos1 = 0;
         }
         trailingPos2 += 1;
         if( trailingPos2 >= optInTimePeriod3 ) {
            trailingPos2 = 0;
         }
         term_Idx = trailingPos3;
         trailingPos3 += 1;
         if( trailingPos3 >= optInTimePeriod3 ) {
            trailingPos3 = 0;
         }
         /* Store only after this bar's last input read: the output array may be
          * one of the input arrays.
          */
         outReal[outIdx * outStride] = 100.0 * (output / 7.0);
         /* On well-formed bars every term is non-negative, so a total below zero
          * is the residue a term far larger than the rest of its window left
          * when it retired. Tested here, on the totals the next bar adds to, and
          * not before the output: a non-negative total plus a non-negative term
          * stays non-negative, and after the output nothing a peek returns
          * depends on it. The rebuild sums each window's retained terms oldest
          * first, the state a call starting at the next bar primes.
          * Only the a-totals are tested: a negative b-total fails its division
          * gate. A close below its low makes an a-term, and so a total,
          * genuinely negative, and rebuilding it would run on every bar: negSlot
          * remembers the newest negative term the last rebuild saw, and the
          * rebuild is skipped while that retained slot still holds a negative
          * term, which puts a close below its low in the next output's window.
          * One compare of the smallest a-total, not three: a chain of three
          * compiles to straight-line selects in Rust. The windows are nested,
          * so a1 <= a2 <= a3 and either select stays predictable should a
          * compiler emit it as a branch.
          */
         lowest = (a1Total < a2Total) ? a1Total : a2Total;
         lowest = (a3Total < lowest) ? a3Total : lowest;
         if( (lowest < 0.0) && (negSlot == term_Idx || term_closeMinusTrueLow[negSlot] >= 0.0) ) {
            a1Total = 0.0;
            b1Total = 0.0;
            a2Total = 0.0;
            b2Total = 0.0;
            a3Total = 0.0;
            b3Total = 0.0;
            for( i = 1; i < optInTimePeriod3; i += 1 ) {
               j = term_Idx + i;
               if( j >= optInTimePeriod3 ) {
                  j -= optInTimePeriod3;
               }
               if( i > optInTimePeriod3 - optInTimePeriod1 ) {
                  a1Total += term_closeMinusTrueLow[j];
                  b1Total += term_trueRange[j];
               }
               if( i > optInTimePeriod3 - optInTimePeriod2 ) {
                  a2Total += term_closeMinusTrueLow[j];
                  b2Total += term_trueRange[j];
               }
               a3Total += term_closeMinusTrueLow[j];
               b3Total += term_trueRange[j];
               if( term_closeMinusTrueLow[j] < 0.0 ) {
                  negSlot = j;
               }
            }
         }
         /* Increment indexes */
         outIdx += 1;
         today += 1;
      }
      /* All done. Indicate the output limits and return. */
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capCb_term = maxIdx_term + 1;
      if( capCb_term > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod1 = optInTimePeriod1;
      sp.optInTimePeriod2 = optInTimePeriod2;
      sp.optInTimePeriod3 = optInTimePeriod3;
      sp.a1Total = a1Total;
      sp.b1Total = b1Total;
      sp.a2Total = a2Total;
      sp.b2Total = b2Total;
      sp.a3Total = a3Total;
      sp.b3Total = b3Total;
      sp.negSlot = negSlot;
      sp.trailingPos1 = trailingPos1;
      sp.trailingPos2 = trailingPos2;
      sp.trailingPos3 = trailingPos3;
      sp.nullRun = nullRun;
      sp.term_Idx = term_Idx;
      sp.maxIdx_term = maxIdx_term;
      sp.lag1_inClose = inClose[historyLen - 1];
      sp.cb_term_closeMinusTrueLow = term_closeMinusTrueLow;
      sp.cb_term_trueRange = term_trueRange;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* ultoscOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   UltoscStream ultoscOpenAndFillInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      UltoscStream sp = new UltoscStream(this);
      RetCode retCode = ultoscOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ULTOSC openAndFill", inHigh.length, startIdx, ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3));
      }
      throw streamFailure("ULTOSC openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind ultoscOpen (composition seam). */
   UltoscStream ultoscOpenInternal( double inHigh[], double inLow[], double inClose[], int startIdx, int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3 )
   {
      UltoscStream sp = new UltoscStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = ultoscOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ULTOSC open", inHigh.length, startIdx, ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3));
      }
      throw streamFailure("ULTOSC open", retCode);
   }
   /**
    * Open a live ULTOSC stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ultosc} at that bar.
    * <p>The history must hold at least {@code ultoscLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public UltoscStream ultoscOpen( double inHigh[], double inLow[], double inClose[], int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3 )
   {
      requireArgument("ULTOSC open", "inHigh", inHigh);
      requireHistory("ULTOSC open", inHigh.length);
      requireArgument("ULTOSC open", "inLow", inLow);
      requireArgument("ULTOSC open", "inClose", inClose);
      requireHistoryLength("ULTOSC open", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("ULTOSC open", "inClose", inClose.length, inHigh.length);
      return ultoscOpenInternal(inHigh, inLow, inClose, 0, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3);
   }
   /**
    * {@link Core#ultoscOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ultosc} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link UltoscStream#outRange()}.
    */
   public UltoscStream ultoscOpenAndFill( double inHigh[], double inLow[], double inClose[], int optInTimePeriod1, int optInTimePeriod2, int optInTimePeriod3, double outReal[] )
   {
      requireArgument("ULTOSC openAndFill", "inHigh", inHigh);
      requireHistory("ULTOSC openAndFill", inHigh.length);
      requireArgument("ULTOSC openAndFill", "inLow", inLow);
      requireArgument("ULTOSC openAndFill", "inClose", inClose);
      int guardOutLen = openFillCount("ULTOSC openAndFill", inHigh.length, ultoscLookback(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3));
      requireHistoryLength("ULTOSC openAndFill", "inLow", inLow.length, inHigh.length);
      requireHistoryLength("ULTOSC openAndFill", "inClose", inClose.length, inHigh.length);
      requireLength("ULTOSC openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow || outReal == inClose ) {
         throw streamFailure("ULTOSC openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return ultoscOpenAndFillInternal(inHigh, inLow, inClose, 0, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, outReal);
   }
