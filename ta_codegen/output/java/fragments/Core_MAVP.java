/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  YV       Yvictor (@Yvictor)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  021807 MF     Initial Version
 *  072026 MF,CC  Fix #130. Stage results locally so in-place (outReal==inReal)
 *                calls no longer corrupt the input the ma() passes re-read.
 *  072626 MF,CC  #143. Group outputs by clamped period (counting sort) and
 *                bound each ma() pass at its period's last use.
 *  072726 MF,CC  #145. Index the bucket table relative to the smallest period
 *                used, and bound it so an off-contract period cannot overflow.
 *  080326 MF,CC  Split the size temp from the cast-fed period temp (#160).
 *  092526 MF,CC  #442. Allocate the multi-period buffers on that path only.
 *  100226 MF,CC  #497. An inverted window is refused with the range untouched.
 *  103026 YV,CC  Equal bounds skip the period clamp scan (PR #563).
 *  120226 MF,CC  Period clamp as selects, floor at 1 hoisted onto the bounds.
 */

   /**
    * Number of leading input bars {@link Core#mavp} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInMinPeriod Lower clamp for the per-bar period (default 2; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMaxPeriod Upper clamp for the per-bar period (default 30;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type applied (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int mavpLookback( int optInMinPeriod, int optInMaxPeriod, MAType optInMAType )
   {
      if( optInMAType == null ) {
         return -1;
      }
      if( optInMinPeriod == Integer.MIN_VALUE ) {
         optInMinPeriod = 2;
      } else if( optInMinPeriod < 1 || optInMinPeriod > 10000 ) {
         return -1;
      }
      if( optInMaxPeriod == Integer.MIN_VALUE ) {
         optInMaxPeriod = 30;
      } else if( optInMaxPeriod < 1 || optInMaxPeriod > 10000 ) {
         return -1;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      /* The same cross-parameter constraint mavp() rejects on. Each period is in
       * range on its own, so no prologue check can catch it, and without this the
       * lookback answers a usable number for a call that cannot run.
       */
      if( optInMinPeriod > optInMaxPeriod ) {
         return -1 ;
      }
      return maLookback(optInMaxPeriod, optInMAType) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#mavp}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInMinPeriod Lower clamp for the per-bar period (default 2; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMaxPeriod Upper clamp for the per-bar period (default 30;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type applied (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int mavpDisplayShift( int optInMinPeriod, int optInMaxPeriod, MAType optInMAType, int outputIdx )
   {
      if( mavpLookback( optInMinPeriod, optInMaxPeriod, optInMAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode mavpImpl( int startIdx,
                     int endIdx,
                     double inReal[],
                     double inPeriods[],
                     int optInMinPeriod,
                     int optInMaxPeriod,
                     MAType optInMAType,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      int i;
      int lookbackTotal;
      int outputSize;
      int firstOut;
      int tempInt;
      int curPeriod;
      double tempPeriod;
      double minPeriodReal;
      double maxPeriodReal;
      int firstOccurrence;
      int lastOccurrence;
      int bucketStart;
      int bucketEnd;
      int minUsed;
      int maxUsed;
      int[] localPeriodArray;
      int[] sortedIdx;
      int[] bucketOfs;
      double[] localOutputArray;
      double[] localFinalArray;
      int finalIsAllocated;
      MInteger localBegIdx = new MInteger();
      MInteger localNbElement = new MInteger();
      RetCode retCode;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInMinPeriod == Integer.MIN_VALUE ) {
         optInMinPeriod = 2;
      } else if( optInMinPeriod < 1 || optInMinPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMaxPeriod == Integer.MIN_VALUE ) {
         optInMaxPeriod = 30;
      } else if( optInMaxPeriod < 1 || optInMaxPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      /* An inverted period window (min above max) is an invalid parameter
       * combination: the per-bar clamp below would push a period above
       * optInMaxPeriod, exceeding the lookback and reading uninitialized
       * results. Reject it cleanly instead of returning garbage.
       */
      if( optInMinPeriod > optInMaxPeriod ) {
         return RetCode.BAD_PARAM ;
      }
      /* Identify the minimum number of price bar needed
       * to calculate at least one output.
       */
      lookbackTotal = maLookback(optInMaxPeriod, optInMAType);
      /* Move up the start index if there is not
       * enough initial data.
       */
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* Calculate exact output size. A dedicated temp: tempInt is the cast-fed
       * period below, which the Rust backend types SIGNED (#160) — reusing it
       * here would drag this index arithmetic into i32.
       */
      if( lookbackTotal > startIdx ) {
         firstOut = lookbackTotal;
      } else {
         firstOut = startIdx;
      }
      if( firstOut > endIdx ) {
         /* No output */
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outputSize = endIdx - firstOut + 1;
      localPeriodArray = new int[(int)(outputSize * 1)];
      /* In-place defence (issue #130): each ma() pass below re-reads inReal over
       * the full range, so with outReal==inReal the results are staged in a
       * scratch buffer and copied once at the end. A regular call writes
       * straight to outReal and skips both the allocation and the copy.
       */
      finalIsAllocated = 0;
      if( outReal == inReal ) {
         finalIsAllocated = 1;
         localFinalArray = new double[(int)(outputSize * 1)];
      } else {
         localFinalArray = outReal;
      }
      /* Read the caller array of period, truncate to min/max, and track the
       * range of periods actually used so all later work is sized by the data,
       * not by optInMaxPeriod. The floor at 1 on both real bounds (and on
       * minUsed's start value) keeps a period below 1 from indexing the
       * occurrence tables out of range.
       * mavp.yaml's period range starts at 1, so it is inert through the API;
       * it is kept because this file is the source of truth for every backend
       * and it makes the shared source safe by construction rather than by
       * trusting each backend's prologue to be identical.
       */
      minUsed = optInMaxPeriod;
      if( minUsed < 1 ) {
         minUsed = 1;
      }
      maxUsed = 1;
      /* Both bounds widened once, outside the loop. In the C backend, left to the
       * compiler, only the first of the two is hoisted.
       */
      minPeriodReal = optInMinPeriod;
      maxPeriodReal = optInMaxPeriod;
      if( minPeriodReal < 1.0 ) {
         minPeriodReal = 1.0;
      }
      if( maxPeriodReal < 1.0 ) {
         maxPeriodReal = 1.0;
      }
      /* Equal bounds clamp every period to the same value, so the period array
       * is left unwritten: only the multi-period path may read it.
       */
      if( optInMinPeriod == optInMaxPeriod ) {
         maxUsed = minUsed;
      } else {
         for( i = 0; i < outputSize; i += 1 ) {
            /* Clamp in the real domain, then narrow: C leaves an out-of-range
             * narrowing undefined. Each select keeps the input on the side where
             * its comparison is true, so a NaN takes the minimum.
             * Keep every statement a select: in Rust an if here keeps every
             * bounds check and mispredicts on a varying period series.
             */
            tempPeriod = inPeriods[startIdx + i];
            tempPeriod = (tempPeriod > minPeriodReal) ? tempPeriod : minPeriodReal;
            tempPeriod = (tempPeriod < maxPeriodReal) ? tempPeriod : maxPeriodReal;
            tempInt = (int)tempPeriod;
            localPeriodArray[i] = tempInt;
            minUsed = (tempInt < minUsed) ? tempInt : minUsed;
            maxUsed = (tempInt > maxUsed) ? tempInt : maxUsed;
         }
      }
      /* Bound the bucket table before sizing it.
       *
       * Unreachable through the API: mavp.yaml's period range keeps the spread
       * below this bound. It is kept because it protects a
       * memory-safety property and this file is the source of truth for four
       * backends — without it the size expression below can overflow (signed
       * overflow in C, a wrapped negative in Java, a usize underflow panic in
       * Rust), and the four bodies would rest on each backend's prologue being
       * byte-for-byte equivalent, which nothing here states or checks. One
       * integer comparison per call is a cheap way not to depend on that.
       *
       * Written as a plain integer comparison on purpose — that is the only
       * construct that means the same thing in every backend. A (size_t) cast
       * would NOT help: this dialect's size_t parses to the generic index type
       * and renders back as int in both the C and the Java output (it is a
       * Rust-only annotation).
       *
       * If you delete this, delete the clamps and the comments together.
       */
      if( maxUsed < minUsed || maxUsed - minUsed > 100000 ) {
         return RetCode.BAD_PARAM ;
      }
      if( minUsed == maxUsed ) {
         /* Single distinct period: one MA pass, written straight into the
          * destination buffer. Nothing to group or copy.
          */
         OutRange _xr0 = ma(startIdx, endIdx, inReal, minUsed, optInMAType, localFinalArray);
         localBegIdx.value = _xr0.begIdx();
         localNbElement.value = _xr0.count();
         retCode = RetCode.SUCCESS;
      } else {
         localOutputArray = new double[(int)(outputSize * 1)];
         sortedIdx = new int[(int)(outputSize * 1)];
         bucketOfs = new int[(int)((maxUsed - minUsed + 2) * 1)];
         /* Counting sort: sortedIdx ends up holding the output indices ordered
          * by period, one contiguous ascending slice per distinct period, with
          * bucketOfs[p] the end of period p's slice.
          */
         for( curPeriod = minUsed; curPeriod <= maxUsed + 1; curPeriod += 1 ) {
            bucketOfs[curPeriod - minUsed] = 0;
         }
         for( i = 0; i < outputSize; i += 1 ) {
            /* Staged through tempInt, not indexed inline: the Rust backend only
             * coerces an int-array read to the index type when it is a DIRECT
             * operand, so bucketOfs[localPeriodArray[i]+1-minUsed] would mix
             * i32 with usize and fail to compile.
             */
            tempInt = localPeriodArray[i];
            bucketOfs[tempInt + 1 - minUsed] = bucketOfs[tempInt + 1 - minUsed] + 1;
         }
         for( curPeriod = minUsed; curPeriod <= maxUsed; curPeriod += 1 ) {
            bucketOfs[curPeriod + 1 - minUsed] = bucketOfs[curPeriod + 1 - minUsed] + bucketOfs[curPeriod - minUsed];
         }
         for( i = 0; i < outputSize; i += 1 ) {
            tempInt = localPeriodArray[i];
            sortedIdx[bucketOfs[tempInt - minUsed]] = i;
            bucketOfs[tempInt - minUsed] = bucketOfs[tempInt - minUsed] + 1;
         }
         /* One MA pass per period actually requested, ending at the last output
          * that uses it: outputs before that point cannot depend on later input
          * (every MA here fills forward), so the shorter range is bit-identical.
          * The pass must still START at startIdx: the window MAs (SMA, WMA,
          * TRIMA, HMA) slide a running accumulator seeded at startIdx-lookback,
          * so starting at the period's first use would change the rounding path
          * and break bit-identity, as would moving any recursive MA's warm-up.
          * The direct indexing of localOutputArray also relies on ma_lookback
          * being non-decreasing in the period, so the inner call never moves
          * its own start up. Both properties are pinned by the MAVP/GROUPING
          * regression test.
          */
         bucketStart = 0;
         for( curPeriod = minUsed; curPeriod <= maxUsed; curPeriod += 1 ) {
            bucketEnd = bucketOfs[curPeriod - minUsed];
            if( bucketEnd > bucketStart ) {
               firstOccurrence = sortedIdx[bucketStart];
               lastOccurrence = sortedIdx[bucketEnd - 1];
               /* Calculation of the MA required. */
               OutRange _xr1 = ma(startIdx, startIdx + lastOccurrence, inReal, curPeriod, optInMAType, localOutputArray);
               localBegIdx.value = _xr1.begIdx();
               localNbElement.value = _xr1.count();
               retCode = RetCode.SUCCESS;
               if( lastOccurrence - firstOccurrence == bucketEnd - 1 - bucketStart ) {
                  /* The period's outputs form one contiguous run: block copy. */
                  System.arraycopy(localOutputArray, firstOccurrence, localFinalArray, firstOccurrence, (bucketEnd - bucketStart) * 1);
               } else {
                  for( i = bucketStart; i < bucketEnd; i += 1 ) {
                     tempInt = sortedIdx[i];
                     localFinalArray[tempInt] = localOutputArray[tempInt];
                  }
               }
            }
            bucketStart = bucketEnd;
         }
      }
      if( localFinalArray != outReal ) {
         System.arraycopy(localFinalArray, 0, outReal, 0, outputSize * 1);
      }
      /* Done. Inform the caller of the success. */
      outBegIdx.value = startIdx;
      outNBElement.value = outputSize;
      return RetCode.SUCCESS ;
   }
   RetCode mavpImpl( int startIdx,
                     int endIdx,
                     float inReal[],
                     float inPeriods[],
                     int optInMinPeriod,
                     int optInMaxPeriod,
                     MAType optInMAType,
                     MInteger outBegIdx,
                     MInteger outNBElement,
                     double outReal[] )
   {
      int i;
      int lookbackTotal;
      int outputSize;
      int firstOut;
      int tempInt;
      int curPeriod;
      double tempPeriod;
      double minPeriodReal;
      double maxPeriodReal;
      int firstOccurrence;
      int lastOccurrence;
      int bucketStart;
      int bucketEnd;
      int minUsed;
      int maxUsed;
      int[] localPeriodArray;
      int[] sortedIdx;
      int[] bucketOfs;
      double[] localOutputArray;
      double[] localFinalArray;
      int finalIsAllocated;
      MInteger localBegIdx = new MInteger();
      MInteger localNbElement = new MInteger();
      RetCode retCode;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInMinPeriod == Integer.MIN_VALUE ) {
         optInMinPeriod = 2;
      } else if( optInMinPeriod < 1 || optInMinPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMaxPeriod == Integer.MIN_VALUE ) {
         optInMaxPeriod = 30;
      } else if( optInMaxPeriod < 1 || optInMaxPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( optInMinPeriod > optInMaxPeriod ) {
         return RetCode.BAD_PARAM ;
      }
      lookbackTotal = maLookback(optInMaxPeriod, optInMAType);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( lookbackTotal > startIdx ) {
         firstOut = lookbackTotal;
      } else {
         firstOut = startIdx;
      }
      if( firstOut > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outputSize = endIdx - firstOut + 1;
      localPeriodArray = new int[(int)(outputSize * 1)];
      finalIsAllocated = 0;
      if( false ) {
         finalIsAllocated = 1;
         localFinalArray = new double[(int)(outputSize * 1)];
      } else {
         localFinalArray = outReal;
      }
      minUsed = optInMaxPeriod;
      if( minUsed < 1 ) {
         minUsed = 1;
      }
      maxUsed = 1;
      minPeriodReal = optInMinPeriod;
      maxPeriodReal = optInMaxPeriod;
      if( minPeriodReal < 1.0 ) {
         minPeriodReal = 1.0;
      }
      if( maxPeriodReal < 1.0 ) {
         maxPeriodReal = 1.0;
      }
      if( optInMinPeriod == optInMaxPeriod ) {
         maxUsed = minUsed;
      } else {
         for( i = 0; i < outputSize; i += 1 ) {
            tempPeriod = (double)inPeriods[startIdx + i];
            tempPeriod = (tempPeriod > minPeriodReal) ? tempPeriod : minPeriodReal;
            tempPeriod = (tempPeriod < maxPeriodReal) ? tempPeriod : maxPeriodReal;
            tempInt = (int)tempPeriod;
            localPeriodArray[i] = tempInt;
            minUsed = (tempInt < minUsed) ? tempInt : minUsed;
            maxUsed = (tempInt > maxUsed) ? tempInt : maxUsed;
         }
      }
      if( maxUsed < minUsed || maxUsed - minUsed > 100000 ) {
         return RetCode.BAD_PARAM ;
      }
      if( minUsed == maxUsed ) {
         OutRange _xr0 = ma(startIdx, endIdx, inReal, minUsed, optInMAType, localFinalArray);
         localBegIdx.value = _xr0.begIdx();
         localNbElement.value = _xr0.count();
         retCode = RetCode.SUCCESS;
      } else {
         localOutputArray = new double[(int)(outputSize * 1)];
         sortedIdx = new int[(int)(outputSize * 1)];
         bucketOfs = new int[(int)((maxUsed - minUsed + 2) * 1)];
         for( curPeriod = minUsed; curPeriod <= maxUsed + 1; curPeriod += 1 ) {
            bucketOfs[curPeriod - minUsed] = 0;
         }
         for( i = 0; i < outputSize; i += 1 ) {
            tempInt = localPeriodArray[i];
            bucketOfs[tempInt + 1 - minUsed] = bucketOfs[tempInt + 1 - minUsed] + 1;
         }
         for( curPeriod = minUsed; curPeriod <= maxUsed; curPeriod += 1 ) {
            bucketOfs[curPeriod + 1 - minUsed] = bucketOfs[curPeriod + 1 - minUsed] + bucketOfs[curPeriod - minUsed];
         }
         for( i = 0; i < outputSize; i += 1 ) {
            tempInt = localPeriodArray[i];
            sortedIdx[bucketOfs[tempInt - minUsed]] = i;
            bucketOfs[tempInt - minUsed] = bucketOfs[tempInt - minUsed] + 1;
         }
         bucketStart = 0;
         for( curPeriod = minUsed; curPeriod <= maxUsed; curPeriod += 1 ) {
            bucketEnd = bucketOfs[curPeriod - minUsed];
            if( bucketEnd > bucketStart ) {
               firstOccurrence = sortedIdx[bucketStart];
               lastOccurrence = sortedIdx[bucketEnd - 1];
               OutRange _xr1 = ma(startIdx, startIdx + lastOccurrence, inReal, curPeriod, optInMAType, localOutputArray);
               localBegIdx.value = _xr1.begIdx();
               localNbElement.value = _xr1.count();
               retCode = RetCode.SUCCESS;
               if( lastOccurrence - firstOccurrence == bucketEnd - 1 - bucketStart ) {
                  System.arraycopy(localOutputArray, firstOccurrence, localFinalArray, firstOccurrence, (bucketEnd - bucketStart) * 1);
               } else {
                  for( i = bucketStart; i < bucketEnd; i += 1 ) {
                     tempInt = sortedIdx[i];
                     localFinalArray[tempInt] = localOutputArray[tempInt];
                  }
               }
            }
            bucketStart = bucketEnd;
         }
      }
      if( localFinalArray != outReal ) {
         System.arraycopy(localFinalArray, 0, outReal, 0, outputSize * 1);
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outputSize;
      return RetCode.SUCCESS ;
   }
   /**
    * Moving average whose period varies per bar, driven by a companion period
    * series. For each bar it computes an MA of the selected type over the
    * (clamped) period given by inPeriods.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/mavp">ta-lib.org/functions/mavp</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Fractional per-bar periods are truncated to whole numbers before being clamped to the minimum and maximum period.</li>
    * <li>Period values of 1 perform no smoothing (the bar's output equals its input); the minimum allowed period is 1 since 0.6.5.</li>
    * <li>{@code optInMinPeriod} must not exceed {@code optInMaxPeriod}; a larger minimum is rejected.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#mavpLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal series to be averaged.
    * @param inPeriods per-bar desired MA period.
    * @param optInMinPeriod Lower clamp for the per-bar period (default 2; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMaxPeriod Upper clamp for the per-bar period (default 30;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type applied (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outReal variable-period moving average. Must hold at least
    *        {@code endIdx - max(startIdx, mavpLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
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
    * @see Core#ma
    * @see Core#sma
    * @see Core#mama
    * @see Core#t3
    */
   public OutRange mavp( int startIdx,
                         int endIdx,
                         double inReal[],
                         double inPeriods[],
                         int optInMinPeriod,
                         int optInMaxPeriod,
                         MAType optInMAType,
                         double outReal[] )
   {
      requireIndexRange("MAVP", startIdx, endIdx);
      requireArgument("MAVP", "optInMAType", optInMAType);
      int guardStart = clampedStart("MAVP", startIdx, mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MAVP", "inReal", inReal, guardInLen);
      requireLength("MAVP", "inPeriods", inPeriods, guardInLen);
      requireLength("MAVP", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = mavpImpl(startIdx, endIdx, inReal, inPeriods, optInMinPeriod, optInMaxPeriod, optInMAType, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MAVP", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Moving average whose period varies per bar, driven by a companion period
    * series. For each bar it computes an MA of the selected type over the
    * (clamped) period given by inPeriods.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/mavp">ta-lib.org/functions/mavp</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>Fractional per-bar periods are truncated to whole numbers before being clamped to the minimum and maximum period.</li>
    * <li>Period values of 1 perform no smoothing (the bar's output equals its input); the minimum allowed period is 1 since 0.6.5.</li>
    * <li>{@code optInMinPeriod} must not exceed {@code optInMaxPeriod}; a larger minimum is rejected.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#mavpLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal series to be averaged.
    * @param inPeriods per-bar desired MA period.
    * @param optInMinPeriod Lower clamp for the per-bar period (default 2; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMaxPeriod Upper clamp for the per-bar period (default 30;
    *        range 1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Moving-average type applied (default 0 = SMA; values:
    *        0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
    *        10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF,
    *        17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outReal variable-period moving average. Must hold at least
    *        {@code endIdx - max(startIdx, mavpLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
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
    * @see Core#ma
    * @see Core#sma
    * @see Core#mama
    * @see Core#t3
    */
   public OutRange mavp( int startIdx,
                         int endIdx,
                         float inReal[],
                         float inPeriods[],
                         int optInMinPeriod,
                         int optInMaxPeriod,
                         MAType optInMAType,
                         double outReal[] )
   {
      requireIndexRange("MAVP", startIdx, endIdx);
      requireArgument("MAVP", "optInMAType", optInMAType);
      int guardStart = clampedStart("MAVP", startIdx, mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MAVP", "inReal", inReal, guardInLen);
      requireLength("MAVP", "inPeriods", inPeriods, guardInLen);
      requireLength("MAVP", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = mavpImpl(startIdx, endIdx, inReal, inPeriods, optInMinPeriod, optInMaxPeriod, optInMAType, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MAVP", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MAVP stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#mavp} over the same series.
    * Open with {@link Core#mavpOpen}; there is no close — the handle is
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
   public static final class MavpStream {
      private Core core;
      private int optInMinPeriod;
      private int optInMaxPeriod;
      private MAType optInMAType;
      private double cur_outReal;
      private int tapeMask;
      private int tapePos;
      private double[] tape;
      // Empty in window mode; otherwise one sub-MA stream per period in [optInMinPeriod, optInMaxPeriod], advanced in lockstep.
      private MaStream[] bank;
      // Bank steps left before one lands on a maTapeEvent; 0 is always safe.
      private int bankEventCountdown;
      private int outRangeBegIdx;
      private int outRangeCount;

      private MavpStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#mavp} reports over the same bars: the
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
            throw failure("MAVP advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private MavpStream( MavpStream other ) {
         this.core = other.core;
         this.optInMinPeriod = other.optInMinPeriod;
         this.optInMaxPeriod = other.optInMaxPeriod;
         this.optInMAType = other.optInMAType;
         this.cur_outReal = other.cur_outReal;
         this.tapeMask = other.tapeMask;
         this.tapePos = other.tapePos;
         this.tape = other.tape.clone();
         this.bank = new MaStream[other.bank.length];
         for( int bankIdx = 0; bankIdx < other.bank.length; bankIdx++ ) {
            this.bank[bankIdx] = new MaStream(other.bank[bankIdx]);
         }
         this.bankEventCountdown = other.bankEventCountdown;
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
      public double update( double inReal, double inPeriods ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("MAVP update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) || !Double.isFinite(inPeriods) )
            throw nonFiniteBar("MAVP update", !Double.isFinite(inReal) ? "inReal" : "inPeriods");
         core.mavpStepImpl(this, inReal, inPeriods);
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
      public double peek( double inReal, double inPeriods ) {
         if( !Double.isFinite(inReal) || !Double.isFinite(inPeriods) )
            throw nonFiniteBar("MAVP peek", !Double.isFinite(inReal) ? "inReal" : "inPeriods");
         MavpStream sp = this;
         int cp = (int)inPeriods;
         if( cp < sp.optInMinPeriod ) {
            cp = sp.optInMinPeriod;
         } else if( cp > sp.optInMaxPeriod ) {
            cp = sp.optInMaxPeriod;
         }
         int slot = cp - sp.optInMinPeriod;
         double cur_outReal = sp.bank.length == 0 ? core.mavpEvalWindow(sp, inReal, cp) : core.maPeekTape(sp.bank[slot], sp.tape, ((sp.tapePos + 1) & sp.tapeMask) + sp.tapeMask + 1, sp.tapeMask, inReal);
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
      public MavpStream clone() {
         return new MavpStream(this);
      }
   }
   private void mavpStepImpl( MavpStream sp, double inReal, double inPeriods )
   {
      if( sp.bank.length == 0 ) {
         int cp = (int)inPeriods;
         if( cp < sp.optInMinPeriod ) {
            cp = sp.optInMinPeriod;
         } else if( cp > sp.optInMaxPeriod ) {
            cp = sp.optInMaxPeriod;
         }
         double v = mavpEvalWindow(sp, inReal, cp);
         sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;
         sp.tape[sp.tapePos] = inReal;
         sp.cur_outReal = v;
         return;
      }
      int cp = (int)inPeriods;
      if( cp < sp.optInMinPeriod ) {
         cp = sp.optInMinPeriod;
      } else if( cp > sp.optInMaxPeriod ) {
         cp = sp.optInMaxPeriod;
      }
      int slot = cp - sp.optInMinPeriod;
      sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;
      sp.tape[sp.tapePos] = inReal;
      int tapeBase = sp.tapePos + sp.tapeMask + 1;
      for( int bankIdx = 0; bankIdx < sp.bank.length; bankIdx++ ) {
         double subValue = maStepTape(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask, inReal);
         if( bankIdx == slot ) {
            sp.cur_outReal = subValue;
         }
      }
      if( sp.bankEventCountdown == 0 ) {
         mavpBankEvent(sp, tapeBase + 1);
      } else {
         sp.bankEventCountdown--;
      }
   }
   private void mavpBankEvent( MavpStream sp, int tapeBase )
   {
      int next = Integer.MAX_VALUE;
      for( int bankIdx = 0; bankIdx < sp.bank.length; bankIdx++ ) {
         int n = maTapeEvent(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask);
         if( n < next ) {
            next = n;
         }
      }
      sp.bankEventCountdown = next;
   }
   private void mavpTapeOpen( MavpStream sp, double inReal[], int historyLen, int reach )
   {
      int size = 1;
      while( size <= reach ) {
         size <<= 1;
      }
      sp.tape = new double[size];
      sp.tapeMask = size - 1;
      for( int b = historyLen > size ? historyLen - size : 0; b < historyLen; b++ ) {
         sp.tape[b & sp.tapeMask] = inReal[b];
      }
      sp.tapePos = (historyLen - 1) & sp.tapeMask;
   }
   private static boolean mavpWindowMode( MAType t )
   {
      switch( t )
      {
      case ALMA:
      case DISABLED:
         return true;
      default:
         return false;
      }
   }
   private double mavpEvalWindow( MavpStream sp, double inReal, int cp )
   {
      int lb = maLookback(cp, sp.optInMAType);
      double[] win = new double[lb + 1];
      for( int i = 0; i < lb; i++ ) {
         win[i] = sp.tape[(sp.tapePos + sp.tapeMask + 2 - lb + i) & sp.tapeMask];
      }
      win[lb] = inReal;
      double[] out1 = new double[1];
      ma(lb, lb, win, cp, sp.optInMAType, out1);
      return out1[0];
   }
   private RetCode mavpOpenImpl( MavpStream sp, double inReal[], double inPeriods[], int startIdx, int optInMinPeriod, int optInMaxPeriod, MAType optInMAType )
   {
      int historyLen = inReal.length;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inPeriods.length != inReal.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMinPeriod == Integer.MIN_VALUE ) {
         optInMinPeriod = 2;
      } else if( optInMinPeriod < 1 || optInMinPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMaxPeriod == Integer.MIN_VALUE ) {
         optInMaxPeriod = 30;
      } else if( optInMaxPeriod < 1 || optInMaxPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      /* An inverted [min, max] period window is invalid (batch rejects). */
      if( optInMinPeriod > optInMaxPeriod ) {
         return RetCode.BAD_PARAM;
      }
      if( historyLen < mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* Seed EVERY sub at the SHARED max-period lookback, exactly as batch
       * does: it clamps startIdx up to lookback(maxPeriod) and calls the callee
       * with that same start for every period. Seeding each sub at its own
       * (smaller) lookback would seed the recurrence from a different bar and
       * diverge for every period < maxPeriod. */
      int lookbackTotal = maLookback(optInMaxPeriod, optInMAType);
      int subStart = (startIdx < lookbackTotal)? lookbackTotal : startIdx;
      if( historyLen < subStart + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      int nBank = optInMaxPeriod - optInMinPeriod + 1;
      boolean window = mavpWindowMode(optInMAType);
      if( optInMaxPeriod - optInMinPeriod + 1 < 12 ) window = false;
      if( window ) {
         for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {
            if( maLookback(optInMinPeriod + bankIdx, optInMAType) > lookbackTotal ) {
               window = false;
               break;
            }
         }
      }
      if( window ) {
         int cp = (int)inPeriods[historyLen - 1];
         if( cp < optInMinPeriod ) {
            cp = optInMinPeriod;
         } else if( cp > optInMaxPeriod ) {
            cp = optInMaxPeriod;
         }
         sp.optInMinPeriod = optInMinPeriod;
         sp.optInMaxPeriod = optInMaxPeriod;
         sp.optInMAType = optInMAType;
         sp.bank = new MaStream[0];
         mavpTapeOpen(sp, inReal, historyLen, lookbackTotal);
         double[] out1 = new double[1];
         ma(historyLen - 1, historyLen - 1, inReal, cp, optInMAType, out1);
         sp.cur_outReal = out1[0];
         sp.outRangeBegIdx = subStart;
         sp.outRangeCount = historyLen - subStart;
         return RetCode.SUCCESS;
      }
      MaStream[] bank = new MaStream[nBank];
      int reach = 0;
      for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {
         bank[bankIdx] = maOpenInternal(inReal, subStart, optInMinPeriod + bankIdx, optInMAType);
         int slotReach = maTapeDetach(bank[bankIdx]);
         if( slotReach > reach ) {
            reach = slotReach;
         }
      }
      int cp = (int)inPeriods[historyLen - 1];
      if( cp < optInMinPeriod ) {
         cp = optInMinPeriod;
      } else if( cp > optInMaxPeriod ) {
         cp = optInMaxPeriod;
      }
      sp.optInMinPeriod = optInMinPeriod;
      sp.optInMaxPeriod = optInMaxPeriod;
      sp.optInMAType = optInMAType;
      sp.bank = bank;
      mavpTapeOpen(sp, inReal, historyLen, reach);
      sp.cur_outReal = bank[cp - optInMinPeriod].cur_outReal;
      sp.outRangeBegIdx = subStart;
      sp.outRangeCount = historyLen - subStart;
      return RetCode.SUCCESS;
   }
   private RetCode mavpOpenAndFillImpl( MavpStream sp, double inReal[], double inPeriods[], int optInMinPeriod, int optInMaxPeriod, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      int historyLen = inReal.length;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inPeriods.length != inReal.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMinPeriod == Integer.MIN_VALUE ) {
         optInMinPeriod = 2;
      } else if( optInMinPeriod < 1 || optInMinPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMaxPeriod == Integer.MIN_VALUE ) {
         optInMaxPeriod = 30;
      } else if( optInMaxPeriod < 1 || optInMaxPeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( outReal == inReal || outReal == inPeriods ) {
         return RetCode.BAD_PARAM;
      }
      /* An inverted [min, max] period window is invalid (batch rejects). */
      if( optInMinPeriod > optInMaxPeriod ) {
         return RetCode.BAD_PARAM;
      }
      int lookbackTotal = maLookback(optInMaxPeriod, optInMAType);
      if( historyLen < lookbackTotal + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      int nBank = optInMaxPeriod - optInMinPeriod + 1;
      boolean window = mavpWindowMode(optInMAType);
      if( optInMaxPeriod - optInMinPeriod + 1 < 12 ) window = false;
      if( window ) {
         for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {
            if( maLookback(optInMinPeriod + bankIdx, optInMAType) > lookbackTotal ) {
               window = false;
               break;
            }
         }
      }
      if( window ) {
         double[] run = new double[historyLen - lookbackTotal];
         int t1;
         for( int t = lookbackTotal; t < historyLen; t = t1 + 1 ) {
            int cp = (int)inPeriods[t];
            if( cp < optInMinPeriod ) {
               cp = optInMinPeriod;
            } else if( cp > optInMaxPeriod ) {
               cp = optInMaxPeriod;
            }
            for( t1 = t; t1 + 1 < historyLen; t1++ ) {
               int cp2 = (int)inPeriods[t1 + 1];
               if( cp2 < optInMinPeriod ) {
                  cp2 = optInMinPeriod;
               } else if( cp2 > optInMaxPeriod ) {
                  cp2 = optInMaxPeriod;
               }
               if( cp2 != cp ) {
                  break;
               }
            }
            ma(t, t1, inReal, cp, optInMAType, run);
            System.arraycopy(run, 0, outReal, t - lookbackTotal, t1 - t + 1);
         }
         sp.optInMinPeriod = optInMinPeriod;
         sp.optInMaxPeriod = optInMaxPeriod;
         sp.optInMAType = optInMAType;
         sp.bank = new MaStream[0];
         mavpTapeOpen(sp, inReal, historyLen, lookbackTotal);
         outBegIdx.value = lookbackTotal;
         outNBElement.value = historyLen - lookbackTotal;
         sp.cur_outReal = outReal[outNBElement.value - 1];
         return RetCode.SUCCESS;
      }
      /* Seed each sub at the first output bar (lookbackTotal), NOT the last. */
      double[] seedPrefix = java.util.Arrays.copyOfRange(inReal, 0, lookbackTotal + 1);
      MaStream[] bank = new MaStream[nBank];
      int reach = 0;
      for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {
         bank[bankIdx] = maOpenInternal(seedPrefix, lookbackTotal, optInMinPeriod + bankIdx, optInMAType);
         int slotReach = maTapeDetach(bank[bankIdx]);
         if( slotReach > reach ) {
            reach = slotReach;
         }
      }
      /* First output bar (lookbackTotal), then replay the remaining history. */
      int cp = (int)inPeriods[lookbackTotal];
      if( cp < optInMinPeriod ) {
         cp = optInMinPeriod;
      } else if( cp > optInMaxPeriod ) {
         cp = optInMaxPeriod;
      }
      sp.optInMinPeriod = optInMinPeriod;
      sp.optInMaxPeriod = optInMaxPeriod;
      sp.optInMAType = optInMAType;
      sp.bank = bank;
      mavpTapeOpen(sp, seedPrefix, lookbackTotal + 1, reach);
      outReal[0] = bank[cp - optInMinPeriod].cur_outReal;
      for( int t = lookbackTotal + 1; t < historyLen; t++ ) {
         mavpStepImpl(sp, inReal[t], inPeriods[t]);
         outReal[t - lookbackTotal] = sp.cur_outReal;
      }
      outBegIdx.value = lookbackTotal;
      outNBElement.value = historyLen - lookbackTotal;
      sp.cur_outReal = outReal[outNBElement.value - 1];
      return RetCode.SUCCESS;
   }
   /* Internal startIdx-anchored open behind mavpOpen (composition seam). */
   MavpStream mavpOpenInternal( double inReal[], double inPeriods[], int startIdx, int optInMinPeriod, int optInMaxPeriod, MAType optInMAType )
   {
      MavpStream sp = new MavpStream(this);
      RetCode retCode = mavpOpenImpl(sp, inReal, inPeriods, startIdx, optInMinPeriod, optInMaxPeriod, optInMAType);
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MAVP open", inReal.length, startIdx, mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType));
      }
      throw streamFailure("MAVP open", retCode);
   }
   /**
    * Open a live MAVP stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#mavp} at that bar.
    * <p>The history must hold at least {@code mavpLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link MAType#DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MavpStream mavpOpen( double inReal[], double inPeriods[], int optInMinPeriod, int optInMaxPeriod, MAType optInMAType )
   {
      requireArgument("MAVP open", "inReal", inReal);
      requireHistory("MAVP open", inReal.length);
      requireArgument("MAVP open", "optInMAType", optInMAType);
      requireArgument("MAVP open", "inPeriods", inPeriods);
      if( mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType) < 0 ) {
         throw streamFailure("MAVP open", RetCode.BAD_PARAM);
      }
      requireHistoryLength("MAVP open", "inPeriods", inPeriods.length, inReal.length);
      return mavpOpenInternal(inReal, inPeriods, 0, optInMinPeriod, optInMaxPeriod, optInMAType);
   }
   /**
    * {@link Core#mavpOpen} that also fills the output array(s) bit-identically
    * to {@link Core#mavp} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MavpStream#outRange()}.
    */
   public MavpStream mavpOpenAndFill( double inReal[], double inPeriods[], int optInMinPeriod, int optInMaxPeriod, MAType optInMAType, double outReal[] )
   {
      requireArgument("MAVP openAndFill", "inReal", inReal);
      requireHistory("MAVP openAndFill", inReal.length);
      requireArgument("MAVP openAndFill", "optInMAType", optInMAType);
      requireArgument("MAVP openAndFill", "inPeriods", inPeriods);
      int guardOutLen = openFillCount("MAVP openAndFill", inReal.length, mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType));
      requireHistoryLength("MAVP openAndFill", "inPeriods", inPeriods.length, inReal.length);
      requireLength("MAVP openAndFill", "outReal", outReal, guardOutLen);
      MavpStream sp = new MavpStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = mavpOpenAndFillImpl(sp, inReal, inPeriods, optInMinPeriod, optInMaxPeriod, optInMAType, outBegIdx, outNBElement, outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MAVP openAndFill", inReal.length, 0, mavpLookback(optInMinPeriod, optInMaxPeriod, optInMAType));
      }
      throw streamFailure("MAVP openAndFill", retCode);
   }
