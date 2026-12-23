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
 *  090426 MF,CC  First version (issue #359).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  Ratio 1 once ema2 decays below the smallest normal double
 *                (#633).
 */

   /**
    * Number of leading input bars {@link Core#massi} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInFastPeriod Number of bars in each of the two exponential
    *        averages of the high-low range (default 9; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars the ratio is summed over (default
    *        25; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int massiLookback( int optInFastPeriod, int optInSlowPeriod )
   {
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 9;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return -1;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 25;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return -1;
      }
      /* Two stacked EMA warm-ups over the high-low range, then the summation
       * window. The EMA term is exactly the callee's own lookback, which is what
       * makes MASSI inherit TA_FUNC_UNST_EMA -- and it shifts by 2u, not u.
       */
      return emaLookback(optInFastPeriod) * 2 + (optInSlowPeriod - 1) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#massi}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInFastPeriod Number of bars in each of the two exponential
    *        averages of the high-low range (default 9; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars the ratio is summed over (default
    *        25; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int massiDisplayShift( int optInFastPeriod, int optInSlowPeriod, int outputIdx )
   {
      if( massiLookback( optInFastPeriod, optInSlowPeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode massiImpl( int startIdx,
                      int endIdx,
                      double inHigh[],
                      double inLow[],
                      int optInFastPeriod,
                      int optInSlowPeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      double optInK_1;
      double emaBeta;
      double hl;
      double ema1;
      double ema2;
      double sum1;
      double sum2;
      double ratio;
      double total;
      double tempReal;
      int lookbackTotal;
      int lookbackEma;
      int lookbackEma2;
      int today;
      int outIdx;
      int nBar;
      int n2;
      double[] ratioRing;
      int ratioRing_Idx = 0;
      int maxIdx_ratioRing;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 9;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 25;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackEma = emaLookback(optInFastPeriod);
      lookbackEma2 = lookbackEma * 2;
      lookbackTotal = lookbackEma2 + (optInSlowPeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInSlowPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ratioRing = new double[optInSlowPeriod];
      maxIdx_ratioRing = (optInSlowPeriod)-1;
      ratioRing_Idx = 0;
      outBegIdx.value = startIdx;
      /* Dorsey's pipeline in one pass: EMA of the high-low range, EMA of that,
       * their ratio summed over a trailing window.
       *
       * Each stage seeds the way ema.c does -- by default a simple average of that
       * stage's first optInFastPeriod inputs -- and its boundary below is the
       * callee LOOKBACK, never (optInFastPeriod - 1). The two coincide exactly at
       * unstable period 0, which is where every cross-language gate runs, so
       * confusing them is invisible until TA_SetUnstablePeriod(TA_FUNC_UNST_EMA)
       * is warmed. The seed sums accumulate from 0.0 in production order; do not
       * reorder or fuse them (0.0+x is not x for x=-0.0).
       */
      emaBeta = (double)(optInFastPeriod - 1) / (double)(optInFastPeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      ema1 = 0.0;
      ema2 = 0.0;
      sum1 = 0.0;
      sum2 = 0.0;
      total = 0.0;
      tempReal = 0.0;
      /* The first-bar seed does not move with startIdx: the first EMA starts on
       * bar 0, the second on the first one's value where the default seeds it.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         today = 0;
         while( today <= startIdx ) {
            hl = inHigh[today] - inLow[today];
            if( today == 0 ) {
               ema1 = hl;
            } else {
               ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
            }
            if( today >= startIdx - lookbackTotal + lookbackEma ) {
               if( today == startIdx - lookbackTotal + lookbackEma ) {
                  ema2 = ema1;
               } else {
                  ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
               }
            }
            if( today >= startIdx - lookbackTotal + lookbackEma2 ) {
               if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
                  ratio = 1.0;
               } else {
                  ratio = ema1 / ema2;
               }
               ratioRing[ratioRing_Idx] = ratio;
               total = total + ratio;
               ratioRing_Idx++;
               if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
               if( today == startIdx ) {
                  tempReal = total;
                  total = total - ratioRing[ratioRing_Idx];
               }
            }
            today = today + 1;
         }
      } else {
         today = startIdx - lookbackTotal;
         nBar = 0;
         /* Runs through startIdx inclusive: that last pass fills the summation
          * window and so produces the first output.
          */
         while( today <= startIdx ) {
            hl = inHigh[today] - inLow[today];
            if( nBar < optInFastPeriod ) {
               sum1 = sum1 + hl;
               if( nBar == optInFastPeriod - 1 ) {
                  ema1 = sum1 / optInFastPeriod;
               }
            } else {
               ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
            }
            /* The stage counter is compared BEFORE it is subtracted, never after.
             * `n2 = nBar - lookbackEma; if( n2 >= 0 )` is correct in C and broken
             * everywhere else: the Rust backend renders these as usize, so the
             * subtraction underflows for the first lookbackEma bars.
             */
            if( nBar >= lookbackEma ) {
               n2 = nBar - lookbackEma;
               if( n2 < optInFastPeriod ) {
                  sum2 = sum2 + ema1;
                  if( n2 == optInFastPeriod - 1 ) {
                     ema2 = sum2 / optInFastPeriod;
                  }
               } else {
                  ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
               }
            }
            if( nBar >= lookbackEma2 ) {
               /* A flat market is the ratio's continuous limit, 1.0, not the zero
                * that an oscillator centred on zero would report: MASSI's own
                * neutral is optInSlowPeriod. ema2 is tested against the smallest
                * normal double, never an epsilon band -- a smoothed price range
                * carries the quote unit, so a fixed band would pin the whole index
                * at optInSlowPeriod for any instrument quoted under it (issue
                * #253) -- because in a flat run both EMAs decay to a subnormal
                * floor where their quotient is noise.
                */
               if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
                  ratio = 1.0;
               } else {
                  ratio = ema1 / ema2;
               }
               /* TA_SUM's accumulation order -- add, publish, subtract -- reproduced
                * over a ring: the slot written here was emptied out of `total` at the
                * end of the previous bar, so nothing has to be read before the store.
                */
               ratioRing[ratioRing_Idx] = ratio;
               total = total + ratio;
               ratioRing_Idx++;
               if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
               if( nBar == lookbackTotal ) {
                  tempReal = total;
                  total = total - ratioRing[ratioRing_Idx];
               }
            }
            nBar = nBar + 1;
            today = today + 1;
         }
      }
      /* In-place safe: this store lands lookbackTotal bars behind the input
       * cursor, so no bar is written under a read still owed to it.
       */
      outReal[0] = tempReal;
      outIdx = 1;
      while( today <= endIdx ) {
         hl = inHigh[today] - inLow[today];
         ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
         ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
         if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
            ratio = 1.0;
         } else {
            ratio = ema1 / ema2;
         }
         ratioRing[ratioRing_Idx] = ratio;
         total = total + ratio;
         ratioRing_Idx++;
         if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
         tempReal = total;
         total = total - ratioRing[ratioRing_Idx];
         outReal[outIdx] = tempReal;
         outIdx = outIdx + 1;
         today = today + 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode massiImpl( int startIdx,
                      int endIdx,
                      float inHigh[],
                      float inLow[],
                      int optInFastPeriod,
                      int optInSlowPeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      double optInK_1;
      double emaBeta;
      double hl;
      double ema1;
      double ema2;
      double sum1;
      double sum2;
      double ratio;
      double total;
      double tempReal;
      int lookbackTotal;
      int lookbackEma;
      int lookbackEma2;
      int today;
      int outIdx;
      int nBar;
      int n2;
      double[] ratioRing;
      int ratioRing_Idx = 0;
      int maxIdx_ratioRing;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 9;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 25;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      lookbackEma = emaLookback(optInFastPeriod);
      lookbackEma2 = lookbackEma * 2;
      lookbackTotal = lookbackEma2 + (optInSlowPeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInSlowPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ratioRing = new double[optInSlowPeriod];
      maxIdx_ratioRing = (optInSlowPeriod)-1;
      ratioRing_Idx = 0;
      outBegIdx.value = startIdx;
      emaBeta = (double)(optInFastPeriod - 1) / (double)(optInFastPeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      ema1 = 0.0;
      ema2 = 0.0;
      sum1 = 0.0;
      sum2 = 0.0;
      total = 0.0;
      tempReal = 0.0;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         today = 0;
         while( today <= startIdx ) {
            hl = (double)inHigh[today] - (double)inLow[today];
            if( today == 0 ) {
               ema1 = hl;
            } else {
               ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
            }
            if( today >= startIdx - lookbackTotal + lookbackEma ) {
               if( today == startIdx - lookbackTotal + lookbackEma ) {
                  ema2 = ema1;
               } else {
                  ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
               }
            }
            if( today >= startIdx - lookbackTotal + lookbackEma2 ) {
               if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
                  ratio = 1.0;
               } else {
                  ratio = ema1 / ema2;
               }
               ratioRing[ratioRing_Idx] = ratio;
               total = total + ratio;
               ratioRing_Idx++;
               if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
               if( today == startIdx ) {
                  tempReal = total;
                  total = total - ratioRing[ratioRing_Idx];
               }
            }
            today = today + 1;
         }
      } else {
         today = startIdx - lookbackTotal;
         nBar = 0;
         while( today <= startIdx ) {
            hl = (double)inHigh[today] - (double)inLow[today];
            if( nBar < optInFastPeriod ) {
               sum1 = sum1 + hl;
               if( nBar == optInFastPeriod - 1 ) {
                  ema1 = sum1 / optInFastPeriod;
               }
            } else {
               ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
            }
            if( nBar >= lookbackEma ) {
               n2 = nBar - lookbackEma;
               if( n2 < optInFastPeriod ) {
                  sum2 = sum2 + ema1;
                  if( n2 == optInFastPeriod - 1 ) {
                     ema2 = sum2 / optInFastPeriod;
                  }
               } else {
                  ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
               }
            }
            if( nBar >= lookbackEma2 ) {
               if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
                  ratio = 1.0;
               } else {
                  ratio = ema1 / ema2;
               }
               ratioRing[ratioRing_Idx] = ratio;
               total = total + ratio;
               ratioRing_Idx++;
               if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
               if( nBar == lookbackTotal ) {
                  tempReal = total;
                  total = total - ratioRing[ratioRing_Idx];
               }
            }
            nBar = nBar + 1;
            today = today + 1;
         }
      }
      outReal[0] = tempReal;
      outIdx = 1;
      while( today <= endIdx ) {
         hl = (double)inHigh[today] - (double)inLow[today];
         ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
         ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
         if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
            ratio = 1.0;
         } else {
            ratio = ema1 / ema2;
         }
         ratioRing[ratioRing_Idx] = ratio;
         total = total + ratio;
         ratioRing_Idx++;
         if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
         tempReal = total;
         total = total - ratioRing[ratioRing_Idx];
         outReal[outIdx] = tempReal;
         outIdx = outIdx + 1;
         today = today + 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Mass Index: Donald Dorsey's non-directional measure of how the trading
    * range itself is expanding or contracting. The high-low range is smoothed
    * by an exponential moving average, that average is smoothed again by a
    * second one of the same length, and the ratio of the first to the second is
    * summed over a trailing window. Read it as a bulge detector, not a
    * direction. A ratio above one means the range is widening faster than its
    * own smoothing can absorb, so the sum rises; a narrowing range pulls it
    * back down. Dorsey's own rule is the "reversal bulge": the index rising
    * above 27, then falling back under 26.5, warns that the prevailing trend is
    * about to reverse. Which way it reverses has to come from a trend
    * indicator, because the Mass Index has no sign of its own.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/massi">ta-lib.org/functions/massi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The two periods are not interchangeable and are never swapped: {@code optInFastPeriod} is the length of both exponential averages, {@code optInSlowPeriod} the length of the summation window. Some implementations reorder them when the summation window is the shorter of the two; this one does not.</li>
    * <li>When every bar so far is exactly flat, high equal to low, both averages are zero. The ratio is reported as 1 there, so MASSI is exactly {@code optInSlowPeriod}. After any movement, a flat stretch makes the first average decay faster than the second, and MASSI falls towards 0.</li>
    * <li>Implementations disagree on how the exponential averages are seeded. TA-Lib uses its own EMA convention, the simple average of the first {@code optInFastPeriod} inputs, where Tulip Indicators, ta4j and trading-signals seed from a single raw value and converge to these values only after many bars. Published sample vectors, including the one in Achelis, are seeded that way and match only in the tail. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, each is seeded with the first value it is fed instead.</li>
    * <li>MASSI inherits EMA's unstable period rather than owning one, and inherits it twice: when {@code TA_FUNC_UNST_EMA}, set to a count or to an Auto level, discards {@code u} bars from an EMA of {@code optInFastPeriod}, MASSI's first output moves by 2u.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#massiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price.
    * @param inLow Low price.
    * @param optInFastPeriod Number of bars in each of the two exponential
    *        averages of the high-low range (default 9; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars the ratio is summed over (default
    *        25; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Summed ratio of the two smoothed high-low ranges. Must hold
    *        at least {@code endIdx - max(startIdx, massiLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#cvi
    * @see Core#atr
    * @see Core#natr
    * @see Core#trange
    * @see Core#ema
    * @see Core#sum
    */
   public OutRange massi( int startIdx,
                          int endIdx,
                          double inHigh[],
                          double inLow[],
                          int optInFastPeriod,
                          int optInSlowPeriod,
                          double outReal[] )
   {
      requireIndexRange("MASSI", startIdx, endIdx);
      int guardStart = clampedStart("MASSI", startIdx, massiLookback(optInFastPeriod, optInSlowPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MASSI", "inHigh", inHigh, guardInLen);
      requireLength("MASSI", "inLow", inLow, guardInLen);
      requireLength("MASSI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = massiImpl(startIdx, endIdx, inHigh, inLow, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MASSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Mass Index: Donald Dorsey's non-directional measure of how the trading
    * range itself is expanding or contracting. The high-low range is smoothed
    * by an exponential moving average, that average is smoothed again by a
    * second one of the same length, and the ratio of the first to the second is
    * summed over a trailing window. Read it as a bulge detector, not a
    * direction. A ratio above one means the range is widening faster than its
    * own smoothing can absorb, so the sum rises; a narrowing range pulls it
    * back down. Dorsey's own rule is the "reversal bulge": the index rising
    * above 27, then falling back under 26.5, warns that the prevailing trend is
    * about to reverse. Which way it reverses has to come from a trend
    * indicator, because the Mass Index has no sign of its own.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/massi">ta-lib.org/functions/massi</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The two periods are not interchangeable and are never swapped: {@code optInFastPeriod} is the length of both exponential averages, {@code optInSlowPeriod} the length of the summation window. Some implementations reorder them when the summation window is the shorter of the two; this one does not.</li>
    * <li>When every bar so far is exactly flat, high equal to low, both averages are zero. The ratio is reported as 1 there, so MASSI is exactly {@code optInSlowPeriod}. After any movement, a flat stretch makes the first average decay faster than the second, and MASSI falls towards 0.</li>
    * <li>Implementations disagree on how the exponential averages are seeded. TA-Lib uses its own EMA convention, the simple average of the first {@code optInFastPeriod} inputs, where Tulip Indicators, ta4j and trading-signals seed from a single raw value and converge to these values only after many bars. Published sample vectors, including the one in Achelis, are seeded that way and match only in the tail. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, each is seeded with the first value it is fed instead.</li>
    * <li>MASSI inherits EMA's unstable period rather than owning one, and inherits it twice: when {@code TA_FUNC_UNST_EMA}, set to a count or to an Auto level, discards {@code u} bars from an EMA of {@code optInFastPeriod}, MASSI's first output moves by 2u.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#massiLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inHigh High price.
    * @param inLow Low price.
    * @param optInFastPeriod Number of bars in each of the two exponential
    *        averages of the high-low range (default 9; range 2..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param optInSlowPeriod Number of bars the ratio is summed over (default
    *        25; range 2..100000; {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Summed ratio of the two smoothed high-low ranges. Must hold
    *        at least {@code endIdx - max(startIdx, massiLookback(...)) + 1} values,
    *        and never be empty: an empty array is an absent output.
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
    * @see Core#cvi
    * @see Core#atr
    * @see Core#natr
    * @see Core#trange
    * @see Core#ema
    * @see Core#sum
    */
   public OutRange massi( int startIdx,
                          int endIdx,
                          float inHigh[],
                          float inLow[],
                          int optInFastPeriod,
                          int optInSlowPeriod,
                          double outReal[] )
   {
      requireIndexRange("MASSI", startIdx, endIdx);
      int guardStart = clampedStart("MASSI", startIdx, massiLookback(optInFastPeriod, optInSlowPeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MASSI", "inHigh", inHigh, guardInLen);
      requireLength("MASSI", "inLow", inLow, guardInLen);
      requireLength("MASSI", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = massiImpl(startIdx, endIdx, inHigh, inLow, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MASSI", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MASSI stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#massi} over the same series.
    * Open with {@link Core#massiOpen}; there is no close — the handle is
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
   public static final class MassiStream {
      private Core core;
      private int optInFastPeriod;
      private int optInSlowPeriod;
      private double optInK_1;
      private double emaBeta;
      private double ema1;
      private double ema2;
      private double total;
      private int ratioRing_Idx;
      private int maxIdx_ratioRing;
      private double[] cb_ratioRing;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private MassiStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#massi} reports over the same bars: the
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
            throw failure("MASSI advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private MassiStream( MassiStream other ) {
         this.core = other.core;
         this.optInFastPeriod = other.optInFastPeriod;
         this.optInSlowPeriod = other.optInSlowPeriod;
         this.optInK_1 = other.optInK_1;
         this.emaBeta = other.emaBeta;
         this.ema1 = other.ema1;
         this.ema2 = other.ema2;
         this.total = other.total;
         this.ratioRing_Idx = other.ratioRing_Idx;
         this.maxIdx_ratioRing = other.maxIdx_ratioRing;
         this.cb_ratioRing = other.cb_ratioRing.clone();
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
      public double update( double inHigh, double inLow ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("MASSI update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("MASSI update", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         core.massiStepImpl(this, inHigh, inLow);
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
      public double peek( double inHigh, double inLow ) {
         if( !Double.isFinite(inHigh) || !Double.isFinite(inLow) )
            throw nonFiniteBar("MASSI peek", !Double.isFinite(inHigh) ? "inHigh" : "inLow");
         MassiStream sp = this;
         double hl;
         double ratio;
         double tempReal;
         double cur_outReal;
         double ema1 = sp.ema1;
         double ema2 = sp.ema2;
         double total = sp.total;
         int pkSlot0;
         double pkVal0;
         hl = inHigh - inLow;
         ema1 = Math.fma(sp.emaBeta, ema1, sp.optInK_1 * hl);
         ema2 = Math.fma(sp.emaBeta, ema2, sp.optInK_1 * ema1);
         if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
            ratio = 1.0;
         } else {
            ratio = ema1 / ema2;
         }
         total = total + ratio;
         tempReal = total;
         cur_outReal = tempReal;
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
      public MassiStream clone() {
         return new MassiStream(this);
      }
   }
   private void massiStepImpl( MassiStream sp, double inHigh, double inLow )
   {
      double hl;
      double ratio;
      double tempReal;
      hl = inHigh - inLow;
      sp.ema1 = Math.fma(sp.emaBeta, sp.ema1, sp.optInK_1 * hl);
      sp.ema2 = Math.fma(sp.emaBeta, sp.ema2, sp.optInK_1 * sp.ema1);
      if( Math.abs(sp.ema2) < 2.2250738585072014e-308 ) {
         ratio = 1.0;
      } else {
         ratio = sp.ema1 / sp.ema2;
      }
      sp.cb_ratioRing[sp.ratioRing_Idx] = ratio;
      sp.total = sp.total + ratio;
      sp.ratioRing_Idx = sp.ratioRing_Idx + 1;
      if( sp.ratioRing_Idx > sp.maxIdx_ratioRing ) {
         sp.ratioRing_Idx = 0;
      }
      tempReal = sp.total;
      sp.total = sp.total - sp.cb_ratioRing[sp.ratioRing_Idx];
      sp.cur_outReal = tempReal;
   }
   private RetCode massiOpenImpl( MassiStream sp, double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double optInK_1;
      double emaBeta;
      double hl = 0;
      double ema1;
      double ema2;
      double sum1;
      double sum2;
      double ratio = 0;
      double total;
      double tempReal;
      int lookbackTotal;
      int lookbackEma;
      int lookbackEma2;
      int today;
      int outIdx;
      int nBar = 0;
      int n2 = 0;
      double[] ratioRing;
      int ratioRing_Idx = 0;
      int maxIdx_ratioRing = 0;
      int historyLen = inHigh.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( inLow.length != inHigh.length ) {
         return RetCode.BAD_PARAM;
      }
      if( optInFastPeriod == Integer.MIN_VALUE ) {
         optInFastPeriod = 9;
      } else if( optInFastPeriod < 2 || optInFastPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInSlowPeriod == Integer.MIN_VALUE ) {
         optInSlowPeriod = 25;
      } else if( optInSlowPeriod < 2 || optInSlowPeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookbackEma = emaLookback(optInFastPeriod);
      lookbackEma2 = lookbackEma * 2;
      lookbackTotal = lookbackEma2 + (optInSlowPeriod - 1);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInSlowPeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ratioRing = new double[optInSlowPeriod];
      maxIdx_ratioRing = (optInSlowPeriod)-1;
      ratioRing_Idx = 0;
      outBegIdx.value = startIdx;
      /* Dorsey's pipeline in one pass: EMA of the high-low range, EMA of that,
       * their ratio summed over a trailing window.
       *
       * Each stage seeds the way ema.c does -- by default a simple average of that
       * stage's first optInFastPeriod inputs -- and its boundary below is the
       * callee LOOKBACK, never (optInFastPeriod - 1). The two coincide exactly at
       * unstable period 0, which is where every cross-language gate runs, so
       * confusing them is invisible until TA_SetUnstablePeriod(TA_FUNC_UNST_EMA)
       * is warmed. The seed sums accumulate from 0.0 in production order; do not
       * reorder or fuse them (0.0+x is not x for x=-0.0).
       */
      emaBeta = (double)(optInFastPeriod - 1) / (double)(optInFastPeriod + 1);
      optInK_1 = 1.0 - emaBeta;
      if( emaBeta < 0.5 ) {
         emaBeta = 1.0 - optInK_1;
      }
      ema1 = 0.0;
      ema2 = 0.0;
      sum1 = 0.0;
      sum2 = 0.0;
      total = 0.0;
      tempReal = 0.0;
      /* The first-bar seed does not move with startIdx: the first EMA starts on
       * bar 0, the second on the first one's value where the default seeds it.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         today = 0;
         while( today <= startIdx ) {
            hl = inHigh[today] - inLow[today];
            if( today == 0 ) {
               ema1 = hl;
            } else {
               ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
            }
            if( today >= startIdx - lookbackTotal + lookbackEma ) {
               if( today == startIdx - lookbackTotal + lookbackEma ) {
                  ema2 = ema1;
               } else {
                  ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
               }
            }
            if( today >= startIdx - lookbackTotal + lookbackEma2 ) {
               if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
                  ratio = 1.0;
               } else {
                  ratio = ema1 / ema2;
               }
               ratioRing[ratioRing_Idx] = ratio;
               total = total + ratio;
               ratioRing_Idx++;
               if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
               if( today == startIdx ) {
                  tempReal = total;
                  total = total - ratioRing[ratioRing_Idx];
               }
            }
            today = today + 1;
         }
      } else {
         today = startIdx - lookbackTotal;
         nBar = 0;
         /* Runs through startIdx inclusive: that last pass fills the summation
          * window and so produces the first output.
          */
         while( today <= startIdx ) {
            hl = inHigh[today] - inLow[today];
            if( nBar < optInFastPeriod ) {
               sum1 = sum1 + hl;
               if( nBar == optInFastPeriod - 1 ) {
                  ema1 = sum1 / optInFastPeriod;
               }
            } else {
               ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
            }
            /* The stage counter is compared BEFORE it is subtracted, never after.
             * `n2 = nBar - lookbackEma; if( n2 >= 0 )` is correct in C and broken
             * everywhere else: the Rust backend renders these as usize, so the
             * subtraction underflows for the first lookbackEma bars.
             */
            if( nBar >= lookbackEma ) {
               n2 = nBar - lookbackEma;
               if( n2 < optInFastPeriod ) {
                  sum2 = sum2 + ema1;
                  if( n2 == optInFastPeriod - 1 ) {
                     ema2 = sum2 / optInFastPeriod;
                  }
               } else {
                  ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
               }
            }
            if( nBar >= lookbackEma2 ) {
               /* A flat market is the ratio's continuous limit, 1.0, not the zero
                * that an oscillator centred on zero would report: MASSI's own
                * neutral is optInSlowPeriod. ema2 is tested against the smallest
                * normal double, never an epsilon band -- a smoothed price range
                * carries the quote unit, so a fixed band would pin the whole index
                * at optInSlowPeriod for any instrument quoted under it (issue
                * #253) -- because in a flat run both EMAs decay to a subnormal
                * floor where their quotient is noise.
                */
               if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
                  ratio = 1.0;
               } else {
                  ratio = ema1 / ema2;
               }
               /* TA_SUM's accumulation order -- add, publish, subtract -- reproduced
                * over a ring: the slot written here was emptied out of `total` at the
                * end of the previous bar, so nothing has to be read before the store.
                */
               ratioRing[ratioRing_Idx] = ratio;
               total = total + ratio;
               ratioRing_Idx++;
               if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
               if( nBar == lookbackTotal ) {
                  tempReal = total;
                  total = total - ratioRing[ratioRing_Idx];
               }
            }
            nBar = nBar + 1;
            today = today + 1;
         }
      }
      /* In-place safe: this store lands lookbackTotal bars behind the input
       * cursor, so no bar is written under a read still owed to it.
       */
      outReal[0 * outStride] = tempReal;
      outIdx = 1;
      while( today <= endIdx ) {
         hl = inHigh[today] - inLow[today];
         ema1 = Math.fma(emaBeta, ema1, optInK_1 * hl);
         ema2 = Math.fma(emaBeta, ema2, optInK_1 * ema1);
         if( Math.abs(ema2) < 2.2250738585072014e-308 ) {
            ratio = 1.0;
         } else {
            ratio = ema1 / ema2;
         }
         ratioRing[ratioRing_Idx] = ratio;
         total = total + ratio;
         ratioRing_Idx++;
         if( ratioRing_Idx > maxIdx_ratioRing ) { ratioRing_Idx = 0; }
         tempReal = total;
         total = total - ratioRing[ratioRing_Idx];
         outReal[outIdx * outStride] = tempReal;
         outIdx = outIdx + 1;
         today = today + 1;
      }
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int capCb_ratioRing = maxIdx_ratioRing + 1;
      if( capCb_ratioRing > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInFastPeriod = optInFastPeriod;
      sp.optInSlowPeriod = optInSlowPeriod;
      sp.optInK_1 = optInK_1;
      sp.emaBeta = emaBeta;
      sp.ema1 = ema1;
      sp.ema2 = ema2;
      sp.total = total;
      sp.ratioRing_Idx = ratioRing_Idx;
      sp.maxIdx_ratioRing = maxIdx_ratioRing;
      sp.cb_ratioRing = ratioRing;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* massiOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MassiStream massiOpenAndFillInternal( double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      MassiStream sp = new MassiStream(this);
      RetCode retCode = massiOpenImpl(sp, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MASSI openAndFill", inHigh.length, startIdx, massiLookback(optInFastPeriod, optInSlowPeriod));
      }
      throw streamFailure("MASSI openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind massiOpen (composition seam). */
   MassiStream massiOpenInternal( double inHigh[], double inLow[], int startIdx, int optInFastPeriod, int optInSlowPeriod )
   {
      MassiStream sp = new MassiStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = massiOpenImpl(sp, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MASSI open", inHigh.length, startIdx, massiLookback(optInFastPeriod, optInSlowPeriod));
      }
      throw streamFailure("MASSI open", retCode);
   }
   /**
    * Open a live MASSI stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#massi} at that bar.
    * <p>The history must hold at least {@code massiLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MassiStream massiOpen( double inHigh[], double inLow[], int optInFastPeriod, int optInSlowPeriod )
   {
      requireArgument("MASSI open", "inHigh", inHigh);
      requireHistory("MASSI open", inHigh.length);
      requireArgument("MASSI open", "inLow", inLow);
      requireHistoryLength("MASSI open", "inLow", inLow.length, inHigh.length);
      return massiOpenInternal(inHigh, inLow, 0, optInFastPeriod, optInSlowPeriod);
   }
   /**
    * {@link Core#massiOpen} that also fills the output array(s) bit-identically
    * to {@link Core#massi} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MassiStream#outRange()}.
    */
   public MassiStream massiOpenAndFill( double inHigh[], double inLow[], int optInFastPeriod, int optInSlowPeriod, double outReal[] )
   {
      requireArgument("MASSI openAndFill", "inHigh", inHigh);
      requireHistory("MASSI openAndFill", inHigh.length);
      requireArgument("MASSI openAndFill", "inLow", inLow);
      int guardOutLen = openFillCount("MASSI openAndFill", inHigh.length, massiLookback(optInFastPeriod, optInSlowPeriod));
      requireHistoryLength("MASSI openAndFill", "inLow", inLow.length, inHigh.length);
      requireLength("MASSI openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inHigh || outReal == inLow ) {
         throw streamFailure("MASSI openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return massiOpenAndFillInternal(inHigh, inLow, 0, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
   }
