/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *  QI       QuantIntellect
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 KM     Initial Version (#627).
 *  120226 MF,CC  One division per new peak; 4 bars per batch pass (#627).
 *  121226 QI     A peak under 100/DBL_MAX no longer turns the window into NaN.
 */

/* Using ulcer_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

   /**
    * Number of leading input bars {@link Core#ulcer} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int ulcerLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ulcer}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int ulcerDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( ulcerLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode ulcerImpl( int startIdx,
                      int endIdx,
                      double inReal[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      double peak;
      double scale;
      double up;
      double value;
      double drawdown;
      double sumSq;
      double p0;
      double p1;
      double p2;
      double p3;
      double c0;
      double c1;
      double c2;
      double c3;
      double s0;
      double s1;
      double s2;
      double s3;
      int lookback;
      int today;
      int outIdx;
      int i;
      int j;
      int b;
      int lanes;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      outIdx = 0;
      today = startIdx;
      /* 4 bars per pass, each lane with its own peak, scale and sum, scanned in
       * the base's order: the same bits, with 4 independent chains in flight.
       * Every window of a pass is read before any of its outputs is written, and
       * the next pass reads past them, so outReal may alias inReal. A pass with
       * a non-finite sum writes nothing and leaves the rest to the loop below.
       */
      lanes = 1;
      while( lanes != 0 && today + 3 <= endIdx ) {
         b = today - lookback;
         p0 = inReal[b];
         p1 = inReal[b + 1];
         p2 = inReal[b + 2];
         p3 = inReal[b + 3];
         c0 = 0.0;
         if( p0 != 0.0 ) {
            c0 = 100.0 / p0;
         }
         c1 = 0.0;
         if( p1 != 0.0 ) {
            c1 = 100.0 / p1;
         }
         c2 = 0.0;
         if( p2 != 0.0 ) {
            c2 = 100.0 / p2;
         }
         c3 = 0.0;
         if( p3 != 0.0 ) {
            c3 = 100.0 / p3;
         }
         s0 = 0.0;
         s1 = 0.0;
         s2 = 0.0;
         s3 = 0.0;
         for( j = 1; j < optInTimePeriod; j += 1 ) {
            value = inReal[b + j];
            if( value > p0 ) {
               p0 = value;
               c0 = 0.0;
               if( p0 != 0.0 ) {
                  c0 = 100.0 / p0;
               }
            }
            drawdown = (value - p0) * c0;
            s0 += drawdown * drawdown;
            value = inReal[b + j + 1];
            if( value > p1 ) {
               p1 = value;
               c1 = 0.0;
               if( p1 != 0.0 ) {
                  c1 = 100.0 / p1;
               }
            }
            drawdown = (value - p1) * c1;
            s1 += drawdown * drawdown;
            value = inReal[b + j + 2];
            if( value > p2 ) {
               p2 = value;
               c2 = 0.0;
               if( p2 != 0.0 ) {
                  c2 = 100.0 / p2;
               }
            }
            drawdown = (value - p2) * c2;
            s2 += drawdown * drawdown;
            value = inReal[b + j + 3];
            if( value > p3 ) {
               p3 = value;
               c3 = 0.0;
               if( p3 != 0.0 ) {
                  c3 = 100.0 / p3;
               }
            }
            drawdown = (value - p3) * c3;
            s3 += drawdown * drawdown;
         }
         if( !(Double.isFinite(s0 + s1 + s2 + s3)) ) {
            lanes = 0;
         } else {
            outReal[outIdx] = Math.sqrt(s0 / optInTimePeriod);
            outReal[outIdx + 1] = Math.sqrt(s1 / optInTimePeriod);
            outReal[outIdx + 2] = Math.sqrt(s2 / optInTimePeriod);
            outReal[outIdx + 3] = Math.sqrt(s3 / optInTimePeriod);
            outIdx += 4;
            today += 4;
         }
      }
      while( today <= endIdx ) {
         peak = 0.0;
         scale = 0.0;
         sumSq = 0.0;
         for( i = optInTimePeriod; i-- != 0;  ) {
            value = inReal[today - i];
            if( i == optInTimePeriod - 1 || value > peak ) {
               peak = value;
               scale = 0.0;
               if( peak != 0.0 ) {
                  scale = 100.0 / peak;
               }
            }
            drawdown = (value - peak) * scale;
            sumSq += drawdown * drawdown;
         }
         if( !(Double.isFinite(sumSq)) ) {
            /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
             * again with each such peak and its differences scaled by 2^64,
             * which is exact: every term keeps the bits it has on the series
             * scaled up into range by a power of two.
             */
            peak = 0.0;
            scale = 0.0;
            up = 1.0;
            sumSq = 0.0;
            for( i = optInTimePeriod; i-- != 0;  ) {
               value = inReal[today - i];
               if( i == optInTimePeriod - 1 || value > peak ) {
                  peak = value;
                  up = 1.0;
                  scale = 0.0;
                  if( peak != 0.0 ) {
                     scale = 100.0 / peak;
                  }
                  if( !(Double.isFinite(scale)) ) {
                     up = 1.8446744073709552e19;
                     scale = 100.0 / (peak * up);
                  }
               }
               drawdown = (value - peak) * up * scale;
               sumSq += drawdown * drawdown;
            }
         }
         outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
         today += 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode ulcerImpl( int startIdx,
                      int endIdx,
                      float inReal[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      double peak;
      double scale;
      double up;
      double value;
      double drawdown;
      double sumSq;
      double p0;
      double p1;
      double p2;
      double p3;
      double c0;
      double c1;
      double c2;
      double c3;
      double s0;
      double s1;
      double s2;
      double s3;
      int lookback;
      int today;
      int outIdx;
      int i;
      int j;
      int b;
      int lanes;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      outIdx = 0;
      today = startIdx;
      lanes = 1;
      while( lanes != 0 && today + 3 <= endIdx ) {
         b = today - lookback;
         p0 = (double)inReal[b];
         p1 = (double)inReal[b + 1];
         p2 = (double)inReal[b + 2];
         p3 = (double)inReal[b + 3];
         c0 = 0.0;
         if( p0 != 0.0 ) {
            c0 = 100.0 / p0;
         }
         c1 = 0.0;
         if( p1 != 0.0 ) {
            c1 = 100.0 / p1;
         }
         c2 = 0.0;
         if( p2 != 0.0 ) {
            c2 = 100.0 / p2;
         }
         c3 = 0.0;
         if( p3 != 0.0 ) {
            c3 = 100.0 / p3;
         }
         s0 = 0.0;
         s1 = 0.0;
         s2 = 0.0;
         s3 = 0.0;
         for( j = 1; j < optInTimePeriod; j += 1 ) {
            value = (double)inReal[b + j];
            if( value > p0 ) {
               p0 = value;
               c0 = 0.0;
               if( p0 != 0.0 ) {
                  c0 = 100.0 / p0;
               }
            }
            drawdown = (value - p0) * c0;
            s0 += drawdown * drawdown;
            value = (double)inReal[b + j + 1];
            if( value > p1 ) {
               p1 = value;
               c1 = 0.0;
               if( p1 != 0.0 ) {
                  c1 = 100.0 / p1;
               }
            }
            drawdown = (value - p1) * c1;
            s1 += drawdown * drawdown;
            value = (double)inReal[b + j + 2];
            if( value > p2 ) {
               p2 = value;
               c2 = 0.0;
               if( p2 != 0.0 ) {
                  c2 = 100.0 / p2;
               }
            }
            drawdown = (value - p2) * c2;
            s2 += drawdown * drawdown;
            value = (double)inReal[b + j + 3];
            if( value > p3 ) {
               p3 = value;
               c3 = 0.0;
               if( p3 != 0.0 ) {
                  c3 = 100.0 / p3;
               }
            }
            drawdown = (value - p3) * c3;
            s3 += drawdown * drawdown;
         }
         if( !(Double.isFinite(s0 + s1 + s2 + s3)) ) {
            lanes = 0;
         } else {
            outReal[outIdx] = Math.sqrt(s0 / optInTimePeriod);
            outReal[outIdx + 1] = Math.sqrt(s1 / optInTimePeriod);
            outReal[outIdx + 2] = Math.sqrt(s2 / optInTimePeriod);
            outReal[outIdx + 3] = Math.sqrt(s3 / optInTimePeriod);
            outIdx += 4;
            today += 4;
         }
      }
      while( today <= endIdx ) {
         peak = 0.0;
         scale = 0.0;
         sumSq = 0.0;
         for( i = optInTimePeriod; i-- != 0;  ) {
            value = (double)inReal[today - i];
            if( i == optInTimePeriod - 1 || value > peak ) {
               peak = value;
               scale = 0.0;
               if( peak != 0.0 ) {
                  scale = 100.0 / peak;
               }
            }
            drawdown = (value - peak) * scale;
            sumSq += drawdown * drawdown;
         }
         if( !(Double.isFinite(sumSq)) ) {
            peak = 0.0;
            scale = 0.0;
            up = 1.0;
            sumSq = 0.0;
            for( i = optInTimePeriod; i-- != 0;  ) {
               value = (double)inReal[today - i];
               if( i == optInTimePeriod - 1 || value > peak ) {
                  peak = value;
                  up = 1.0;
                  scale = 0.0;
                  if( peak != 0.0 ) {
                     scale = 100.0 / peak;
                  }
                  if( !(Double.isFinite(scale)) ) {
                     up = 1.8446744073709552e19;
                     scale = 100.0 / (peak * up);
                  }
               }
               drawdown = (value - peak) * up * scale;
               sumSq += drawdown * drawdown;
            }
         }
         outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
         today += 1;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Peter Martin's Ulcer Index: the root mean square of the percent drawdowns
    * from the highest earlier value in each N-bar window. It reads downside
    * volatility only: 0 while the series keeps making new highs, rising with
    * the depth and the duration of declines; upside swings do not count. The
    * Ulcer Index is the denominator of the Martin ratio (Ulcer Performance
    * Index).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ulcer">ta-lib.org/functions/ulcer</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.</li>
    * <li>The peak starts over at the first bar of each window, as in Martin's own computation, so the first value needs N bars. ULCER_ROLL measures each bar from the high of the N bars ending at it instead, the form StockCharts and TradingView publish.</li>
    * <li>Every bar of the window counts in the mean, new highs included.</li>
    * <li>The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the peak.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#ulcerLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price series.
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Root mean square of the percent drawdowns from the window's
    *        running peak. Must hold at least
    *        {@code endIdx - max(startIdx, ulcerLookback(...)) + 1} values, and never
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
    * @see Core#ulcerRoll
    * @see Core#stddev
    * @see Core#sortino
    */
   public OutRange ulcer( int startIdx,
                          int endIdx,
                          double inReal[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("ULCER", startIdx, endIdx);
      int guardStart = clampedStart("ULCER", startIdx, ulcerLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ULCER", "inReal", inReal, guardInLen);
      requireLength("ULCER", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = ulcerImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ULCER", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Peter Martin's Ulcer Index: the root mean square of the percent drawdowns
    * from the highest earlier value in each N-bar window. It reads downside
    * volatility only: 0 while the series keeps making new highs, rising with
    * the depth and the duration of declines; upside swings do not count. The
    * Ulcer Index is the denominator of the Martin ratio (Ulcer Performance
    * Index).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ulcer">ta-lib.org/functions/ulcer</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The input is assumed positive.</b> The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.</li>
    * <li>The peak starts over at the first bar of each window, as in Martin's own computation, so the first value needs N bars. ULCER_ROLL measures each bar from the high of the N bars ending at it instead, the form StockCharts and TradingView publish.</li>
    * <li>Every bar of the window counts in the mean, new highs included.</li>
    * <li>The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the peak.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#ulcerLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Input price series.
    * @param optInTimePeriod Bars in each window (default 14; range 2..10000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Root mean square of the percent drawdowns from the window's
    *        running peak. Must hold at least
    *        {@code endIdx - max(startIdx, ulcerLookback(...)) + 1} values, and never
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
    * @see Core#ulcerRoll
    * @see Core#stddev
    * @see Core#sortino
    */
   public OutRange ulcer( int startIdx,
                          int endIdx,
                          float inReal[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("ULCER", startIdx, endIdx);
      int guardStart = clampedStart("ULCER", startIdx, ulcerLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ULCER", "inReal", inReal, guardInLen);
      requireLength("ULCER", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = ulcerImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ULCER", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ULCER stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ulcer} over the same series.
    * Open with {@link Core#ulcerOpen}; there is no close — the handle is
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
   public static final class UlcerStream {
      private Core core;
      private int optInTimePeriod;
      private int winPos_i;
      private int winCap_i;
      private double[] win_i_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private UlcerStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ulcer} reports over the same bars: the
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
            throw failure("ULCER advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private UlcerStream( UlcerStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.winPos_i = other.winPos_i;
         this.winCap_i = other.winCap_i;
         this.win_i_inReal = other.win_i_inReal.clone();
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
      public double update( double inReal ) {
         if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )
            throw failure("ULCER update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("ULCER update", "inReal");
         core.ulcerStepImpl(this, inReal);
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
      public double peek( double inReal ) {
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("ULCER peek", "inReal");
         UlcerStream sp = this;
         double peak;
         double scale;
         double up;
         double value;
         double drawdown;
         double sumSq;
         int i;
         double cur_outReal;
         int pkSlot0;
         double pkVal0;
         int pkIdx0;
         int pkIdx1;
         pkSlot0 = sp.winPos_i;
         pkVal0 = inReal;
         peak = 0.0;
         scale = 0.0;
         sumSq = 0.0;
         for( i = sp.optInTimePeriod; i-- != 0;  ) {
            pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
            value = (pkIdx0 != pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
            if( i == sp.optInTimePeriod - 1 || value > peak ) {
               peak = value;
               scale = 0.0;
               if( peak != 0.0 ) {
                  scale = 100.0 / peak;
               }
            }
            drawdown = (value - peak) * scale;
            sumSq += drawdown * drawdown;
         }
         if( !(Double.isFinite(sumSq)) ) {
            /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
             * again with each such peak and its differences scaled by 2^64,
             * which is exact: every term keeps the bits it has on the series
             * scaled up into range by a power of two.
             */
            peak = 0.0;
            scale = 0.0;
            up = 1.0;
            sumSq = 0.0;
            for( i = sp.optInTimePeriod; i-- != 0;  ) {
               pkIdx1 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
               value = (pkIdx1 != pkSlot0) ? sp.win_i_inReal[pkIdx1] : pkVal0;
               if( i == sp.optInTimePeriod - 1 || value > peak ) {
                  peak = value;
                  up = 1.0;
                  scale = 0.0;
                  if( peak != 0.0 ) {
                     scale = 100.0 / peak;
                  }
                  if( !(Double.isFinite(scale)) ) {
                     up = 1.8446744073709552e19;
                     scale = 100.0 / (peak * up);
                  }
               }
               drawdown = (value - peak) * up * scale;
               sumSq += drawdown * drawdown;
            }
         }
         cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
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
      public UlcerStream clone() {
         return new UlcerStream(this);
      }
   }
   private void ulcerStepImpl( UlcerStream sp, double inReal )
   {
      double peak;
      double scale;
      double up;
      double value;
      double drawdown;
      double sumSq;
      int i;
      sp.win_i_inReal[sp.winPos_i] = inReal;
      peak = 0.0;
      scale = 0.0;
      sumSq = 0.0;
      for( i = sp.optInTimePeriod; i-- != 0;  ) {
         value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
         if( i == sp.optInTimePeriod - 1 || value > peak ) {
            peak = value;
            scale = 0.0;
            if( peak != 0.0 ) {
               scale = 100.0 / peak;
            }
         }
         drawdown = (value - peak) * scale;
         sumSq += drawdown * drawdown;
      }
      if( !(Double.isFinite(sumSq)) ) {
         /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
          * again with each such peak and its differences scaled by 2^64,
          * which is exact: every term keeps the bits it has on the series
          * scaled up into range by a power of two.
          */
         peak = 0.0;
         scale = 0.0;
         up = 1.0;
         sumSq = 0.0;
         for( i = sp.optInTimePeriod; i-- != 0;  ) {
            value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
            if( i == sp.optInTimePeriod - 1 || value > peak ) {
               peak = value;
               up = 1.0;
               scale = 0.0;
               if( peak != 0.0 ) {
                  scale = 100.0 / peak;
               }
               if( !(Double.isFinite(scale)) ) {
                  up = 1.8446744073709552e19;
                  scale = 100.0 / (peak * up);
               }
            }
            drawdown = (value - peak) * up * scale;
            sumSq += drawdown * drawdown;
         }
      }
      sp.cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
      sp.winPos_i = sp.winPos_i + 1;
      if( sp.winPos_i >= sp.winCap_i ) {
         sp.winPos_i = 0;
      }
   }
   private RetCode ulcerOpenImpl( UlcerStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int lookback;
      int today;
      int outIdx;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 14;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      lookback = optInTimePeriod - 1;
      if( startIdx < lookback ) {
         startIdx = lookback;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      outIdx = 0;
      today = startIdx;
      /* Each window is summed afresh, oldest bar first, so a value does not
       * depend on startIdx. Keep the term unconditional: at a new peak or a tie
       * it is +0.0, a zero peak gives a zero scale, and a test around it is a
       * second branch per bar.
       */
      while( today <= endIdx ) {
         double peak;
         double scale;
         double up;
         double value;
         double drawdown;
         double sumSq;
         int i;
         peak = 0.0;
         scale = 0.0;
         sumSq = 0.0;
         for( i = optInTimePeriod; i-- != 0;  ) {
            value = inReal[today - i];
            if( i == optInTimePeriod - 1 || value > peak ) {
               peak = value;
               scale = 0.0;
               if( peak != 0.0 ) {
                  scale = 100.0 / peak;
               }
            }
            drawdown = (value - peak) * scale;
            sumSq += drawdown * drawdown;
         }
         if( !(Double.isFinite(sumSq)) ) {
            /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
             * again with each such peak and its differences scaled by 2^64,
             * which is exact: every term keeps the bits it has on the series
             * scaled up into range by a power of two.
             */
            peak = 0.0;
            scale = 0.0;
            up = 1.0;
            sumSq = 0.0;
            for( i = optInTimePeriod; i-- != 0;  ) {
               value = inReal[today - i];
               if( i == optInTimePeriod - 1 || value > peak ) {
                  peak = value;
                  up = 1.0;
                  scale = 0.0;
                  if( peak != 0.0 ) {
                     scale = 100.0 / peak;
                  }
                  if( !(Double.isFinite(scale)) ) {
                     up = 1.8446744073709552e19;
                     scale = 100.0 / (peak * up);
                  }
               }
               drawdown = (value - peak) * up * scale;
               sumSq += drawdown * drawdown;
            }
         }
         outReal[outIdx++ * outStride] = Math.sqrt(sumSq / optInTimePeriod);
         today += 1;
      }
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_i = (int)(optInTimePeriod);
      if( cap_i < 1 || cap_i > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      double[] capWin_i_inReal = new double[cap_i];
      System.arraycopy(inReal, historyLen - cap_i, capWin_i_inReal, 0, cap_i);
      sp.optInTimePeriod = optInTimePeriod;
      sp.winPos_i = 0;
      sp.winCap_i = cap_i;
      sp.win_i_inReal = capWin_i_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* ulcerOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   UlcerStream ulcerOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      UlcerStream sp = new UlcerStream(this);
      RetCode retCode = ulcerOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ULCER openAndFill", inReal.length, startIdx, ulcerLookback(optInTimePeriod));
      }
      throw streamFailure("ULCER openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind ulcerOpen (composition seam). */
   UlcerStream ulcerOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      UlcerStream sp = new UlcerStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = ulcerOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ULCER open", inReal.length, startIdx, ulcerLookback(optInTimePeriod));
      }
      throw streamFailure("ULCER open", retCode);
   }
   /**
    * Open a live ULCER stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ulcer} at that bar.
    * <p>The history must hold at least {@code ulcerLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public UlcerStream ulcerOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("ULCER open", "inReal", inReal);
      requireHistory("ULCER open", inReal.length);
      return ulcerOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#ulcerOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ulcer} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link UlcerStream#outRange()}.
    */
   public UlcerStream ulcerOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("ULCER openAndFill", "inReal", inReal);
      requireHistory("ULCER openAndFill", inReal.length);
      int guardOutLen = openFillCount("ULCER openAndFill", inReal.length, ulcerLookback(optInTimePeriod));
      requireLength("ULCER openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("ULCER openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return ulcerOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
