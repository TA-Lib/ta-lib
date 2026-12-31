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
 *  090426 MF,CC  Initial version (#346).
 *  123126 MF,CC  Batch takes each change once for four bars.
 */

/* Using vhf_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

   /**
    * Number of leading input bars {@link Core#vhf} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of trailing closes spanned by the range
    *        (default 28; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int vhfLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 28;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return -1;
      }
      return optInTimePeriod ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#vhf}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of trailing closes spanned by the range
    *        (default 28; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int vhfDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( vhfLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode vhfImpl( int startIdx,
                    int endIdx,
                    double inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      int today;
      int outIdx;
      int lookbackTotal;
      int i;
      int b;
      double highest;
      double lowest;
      double sumChange;
      double prev;
      double tempReal;
      double x0;
      double x1;
      double x2;
      double d0;
      double d1;
      double d2;
      double sum0;
      double sum1;
      double sum2;
      double sum3;
      double high0;
      double high1;
      double high2;
      double low0;
      double low1;
      double low2;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 28;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = vhfLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      /* 4 bars a pass. Each change their windows share is taken once and added to
       * all 4 sums oldest first, as the base adds it: the same bits. From period 4
       * on, today is always a shared bar. A pass reads its windows before it writes
       * their outputs, and the next pass reads past them, so outReal may alias
       * inReal.
       */
      if( optInTimePeriod >= 4 ) {
         while( today + 3 <= endIdx ) {
            b = today - optInTimePeriod + 1;
            x0 = inReal[b];
            x1 = inReal[b + 1];
            x2 = inReal[b + 2];
            d0 = Math.abs(x0 - inReal[b - 1]);
            d1 = Math.abs(x1 - x0);
            d2 = Math.abs(x2 - x1);
            sum0 = d0 + d1 + d2;
            sum1 = d1 + d2;
            sum2 = d2;
            sum3 = 0.0;
            prev = x2;
            highest = inReal[today];
            lowest = highest;
            for( i = b + 3; i <= today; i += 1 ) {
               tempReal = inReal[i];
               d0 = Math.abs(tempReal - prev);
               prev = tempReal;
               sum0 += d0;
               sum1 += d0;
               sum2 += d0;
               sum3 += d0;
               if( tempReal > highest ) {
                  highest = tempReal;
               }
               if( tempReal < lowest ) {
                  lowest = tempReal;
               }
            }
            /* Window k drops the k oldest bars and gains the k newest. */
            high2 = (x2 > highest) ? x2 : highest;
            low2 = (x2 < lowest) ? x2 : lowest;
            high1 = (x1 > high2) ? x1 : high2;
            low1 = (x1 < low2) ? x1 : low2;
            high0 = (x0 > high1) ? x0 : high1;
            low0 = (x0 < low1) ? x0 : low1;
            tempReal = inReal[today + 1];
            d0 = Math.abs(tempReal - prev);
            prev = tempReal;
            sum1 += d0;
            sum2 += d0;
            sum3 += d0;
            if( tempReal > high1 ) {
               high1 = tempReal;
            }
            if( tempReal < low1 ) {
               low1 = tempReal;
            }
            if( tempReal > high2 ) {
               high2 = tempReal;
            }
            if( tempReal < low2 ) {
               low2 = tempReal;
            }
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
            tempReal = inReal[today + 2];
            d0 = Math.abs(tempReal - prev);
            prev = tempReal;
            sum2 += d0;
            sum3 += d0;
            if( tempReal > high2 ) {
               high2 = tempReal;
            }
            if( tempReal < low2 ) {
               low2 = tempReal;
            }
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
            tempReal = inReal[today + 3];
            d0 = Math.abs(tempReal - prev);
            prev = tempReal;
            sum3 += d0;
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
            if( sum0 > 0.0 ) {
               outReal[outIdx] = (high0 - low0) / sum0;
            } else {
               outReal[outIdx] = 0.0;
            }
            if( sum1 > 0.0 ) {
               outReal[outIdx + 1] = (high1 - low1) / sum1;
            } else {
               outReal[outIdx + 1] = 0.0;
            }
            if( sum2 > 0.0 ) {
               outReal[outIdx + 2] = (high2 - low2) / sum2;
            } else {
               outReal[outIdx + 2] = 0.0;
            }
            if( sum3 > 0.0 ) {
               outReal[outIdx + 3] = (highest - lowest) / sum3;
            } else {
               outReal[outIdx + 3] = 0.0;
            }
            outIdx += 4;
            today += 4;
         }
      }
      while( today <= endIdx ) {
         /* The two windows are NOT co-terminal: the extrema span the
          * optInTimePeriod newest closes, while the optInTimePeriod changes reach
          * one bar further back. That is what makes the lookback optInTimePeriod
          * rather than optInTimePeriod-1.
          */
         highest = inReal[today];
         lowest = highest;
         prev = highest;
         sumChange = 0.0;
         for( i = optInTimePeriod; i >= 0; i -= 1 ) {
            tempReal = inReal[today - i];
            if( i < optInTimePeriod ) {
               sumChange += Math.abs(tempReal - prev);
               if( tempReal > highest ) {
                  highest = tempReal;
               }
               if( tempReal < lowest ) {
                  lowest = tempReal;
               }
            }
            prev = tempReal;
         }
         /* A fresh sum of non-negative magnitudes is exactly zero only on an
          * exactly flat window, which forces highest-lowest to zero too. Guard on
          * exact zero, never an epsilon band: a band carries the quote unit and
          * zeroes the filter for anything priced under it (issue #253).
          */
         if( sumChange > 0.0 ) {
            outReal[outIdx] = (highest - lowest) / sumChange;
         } else {
            outReal[outIdx] = 0.0;
         }
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode vhfImpl( int startIdx,
                    int endIdx,
                    float inReal[],
                    int optInTimePeriod,
                    MInteger outBegIdx,
                    MInteger outNBElement,
                    double outReal[] )
   {
      int today;
      int outIdx;
      int lookbackTotal;
      int i;
      int b;
      double highest;
      double lowest;
      double sumChange;
      double prev;
      double tempReal;
      double x0;
      double x1;
      double x2;
      double d0;
      double d1;
      double d2;
      double sum0;
      double sum1;
      double sum2;
      double sum3;
      double high0;
      double high1;
      double high2;
      double low0;
      double low1;
      double low2;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 28;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = vhfLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         return RetCode.SUCCESS ;
      }
      outIdx = 0;
      today = startIdx;
      if( optInTimePeriod >= 4 ) {
         while( today + 3 <= endIdx ) {
            b = today - optInTimePeriod + 1;
            x0 = (double)inReal[b];
            x1 = (double)inReal[b + 1];
            x2 = (double)inReal[b + 2];
            d0 = Math.abs(x0 - (double)inReal[b - 1]);
            d1 = Math.abs(x1 - x0);
            d2 = Math.abs(x2 - x1);
            sum0 = d0 + d1 + d2;
            sum1 = d1 + d2;
            sum2 = d2;
            sum3 = 0.0;
            prev = x2;
            highest = (double)inReal[today];
            lowest = highest;
            for( i = b + 3; i <= today; i += 1 ) {
               tempReal = (double)inReal[i];
               d0 = Math.abs(tempReal - prev);
               prev = tempReal;
               sum0 += d0;
               sum1 += d0;
               sum2 += d0;
               sum3 += d0;
               if( tempReal > highest ) {
                  highest = tempReal;
               }
               if( tempReal < lowest ) {
                  lowest = tempReal;
               }
            }
            high2 = (x2 > highest) ? x2 : highest;
            low2 = (x2 < lowest) ? x2 : lowest;
            high1 = (x1 > high2) ? x1 : high2;
            low1 = (x1 < low2) ? x1 : low2;
            high0 = (x0 > high1) ? x0 : high1;
            low0 = (x0 < low1) ? x0 : low1;
            tempReal = (double)inReal[today + 1];
            d0 = Math.abs(tempReal - prev);
            prev = tempReal;
            sum1 += d0;
            sum2 += d0;
            sum3 += d0;
            if( tempReal > high1 ) {
               high1 = tempReal;
            }
            if( tempReal < low1 ) {
               low1 = tempReal;
            }
            if( tempReal > high2 ) {
               high2 = tempReal;
            }
            if( tempReal < low2 ) {
               low2 = tempReal;
            }
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
            tempReal = (double)inReal[today + 2];
            d0 = Math.abs(tempReal - prev);
            prev = tempReal;
            sum2 += d0;
            sum3 += d0;
            if( tempReal > high2 ) {
               high2 = tempReal;
            }
            if( tempReal < low2 ) {
               low2 = tempReal;
            }
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
            tempReal = (double)inReal[today + 3];
            d0 = Math.abs(tempReal - prev);
            prev = tempReal;
            sum3 += d0;
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
            if( sum0 > 0.0 ) {
               outReal[outIdx] = (high0 - low0) / sum0;
            } else {
               outReal[outIdx] = 0.0;
            }
            if( sum1 > 0.0 ) {
               outReal[outIdx + 1] = (high1 - low1) / sum1;
            } else {
               outReal[outIdx + 1] = 0.0;
            }
            if( sum2 > 0.0 ) {
               outReal[outIdx + 2] = (high2 - low2) / sum2;
            } else {
               outReal[outIdx + 2] = 0.0;
            }
            if( sum3 > 0.0 ) {
               outReal[outIdx + 3] = (highest - lowest) / sum3;
            } else {
               outReal[outIdx + 3] = 0.0;
            }
            outIdx += 4;
            today += 4;
         }
      }
      while( today <= endIdx ) {
         highest = (double)inReal[today];
         lowest = highest;
         prev = highest;
         sumChange = 0.0;
         for( i = optInTimePeriod; i >= 0; i -= 1 ) {
            tempReal = (double)inReal[today - i];
            if( i < optInTimePeriod ) {
               sumChange += Math.abs(tempReal - prev);
               if( tempReal > highest ) {
                  highest = tempReal;
               }
               if( tempReal < lowest ) {
                  lowest = tempReal;
               }
            }
            prev = tempReal;
         }
         if( sumChange > 0.0 ) {
            outReal[outIdx] = (highest - lowest) / sumChange;
         } else {
            outReal[outIdx] = 0.0;
         }
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Vertical Horizontal Filter: Adam White's trend-versus-range filter, the
    * range a window covered divided by the path it actually travelled. Bounded
    * in [0,1]. Values near 1 mean the market covered most of its path in one
    * direction (trending); values near 0 mean it retraced repeatedly and went
    * nowhere (choppy). Like ADX it measures trend <i>strength</i>, not
    * direction, but it uses no smoothing and carries no recursion. A common use
    * is regime selection: run trend-following logic while VHF is high,
    * oscillator logic while it is low.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/vhf">ta-lib.org/functions/vhf</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A window whose closes are all identical has no vertical movement and no horizontal movement. VHF reports 0 there. Other libraries differ: Tulip Indicators leaves the division unguarded and emits NaN, pandas-ta-classic perturbs the numerator and emits +Inf.</li>
    * <li>Adam White later described an 18-bar VHF smoothed by a 6-bar moving average. That variant is not implemented here; apply a moving average to {@code outReal} to obtain it.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#vhfLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/value series, canonically the close.
    * @param optInTimePeriod Number of trailing closes spanned by the range
    *        (default 28; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal Vertical Horizontal Filter value. Must hold at least
    *        {@code endIdx - max(startIdx, vhfLookback(...)) + 1} values, and never be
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
    * @see Core#adx
    * @see Core#cmo
    * @see Core#cmou
    */
   public OutRange vhf( int startIdx,
                        int endIdx,
                        double inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("VHF", startIdx, endIdx);
      int guardStart = clampedStart("VHF", startIdx, vhfLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("VHF", "inReal", inReal, guardInLen);
      requireLength("VHF", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = vhfImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("VHF", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Vertical Horizontal Filter: Adam White's trend-versus-range filter, the
    * range a window covered divided by the path it actually travelled. Bounded
    * in [0,1]. Values near 1 mean the market covered most of its path in one
    * direction (trending); values near 0 mean it retraced repeatedly and went
    * nowhere (choppy). Like ADX it measures trend <i>strength</i>, not
    * direction, but it uses no smoothing and carries no recursion. A common use
    * is regime selection: run trend-following logic while VHF is high,
    * oscillator logic while it is low.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/vhf">ta-lib.org/functions/vhf</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A window whose closes are all identical has no vertical movement and no horizontal movement. VHF reports 0 there. Other libraries differ: Tulip Indicators leaves the division unguarded and emits NaN, pandas-ta-classic perturbs the numerator and emits +Inf.</li>
    * <li>Adam White later described an 18-bar VHF smoothed by a 6-bar moving average. That variant is not implemented here; apply a moving average to {@code outReal} to obtain it.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#vhfLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price/value series, canonically the close.
    * @param optInTimePeriod Number of trailing closes spanned by the range
    *        (default 28; range 2..100000; {@code Integer.MIN_VALUE} selects the
    *        default).
    * @param outReal Vertical Horizontal Filter value. Must hold at least
    *        {@code endIdx - max(startIdx, vhfLookback(...)) + 1} values, and never be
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
    * @see Core#adx
    * @see Core#cmo
    * @see Core#cmou
    */
   public OutRange vhf( int startIdx,
                        int endIdx,
                        float inReal[],
                        int optInTimePeriod,
                        double outReal[] )
   {
      requireIndexRange("VHF", startIdx, endIdx);
      int guardStart = clampedStart("VHF", startIdx, vhfLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("VHF", "inReal", inReal, guardInLen);
      requireLength("VHF", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = vhfImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("VHF", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live VHF stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#vhf} over the same series.
    * Open with {@link Core#vhfOpen}; there is no close — the handle is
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
   public static final class VhfStream {
      private int optInTimePeriod;
      private int winPos_i;
      private int winCap_i;
      private double[] win_i_inReal;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private VhfStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#vhf} reports over the same bars: the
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
            throw failure("VHF advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private VhfStream( VhfStream other ) {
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
            throw failure("VHF update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("VHF update", "inReal");
         Core.vhfStepImpl(this, inReal);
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
            throw nonFiniteBar("VHF peek", "inReal");
         VhfStream sp = this;
         int i;
         double highest;
         double lowest;
         double sumChange;
         double prev;
         double tempReal;
         double cur_outReal;
         int pkSlot0;
         double pkVal0;
         int pkIdx0;
         pkSlot0 = sp.winPos_i;
         pkVal0 = inReal;
         /* The two windows are NOT co-terminal: the extrema span the
          * optInTimePeriod newest closes, while the optInTimePeriod changes reach
          * one bar further back. That is what makes the lookback optInTimePeriod
          * rather than optInTimePeriod-1.
          */
         highest = inReal;
         lowest = highest;
         prev = highest;
         sumChange = 0.0;
         for( i = sp.optInTimePeriod; i >= 0; i -= 1 ) {
            pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
            tempReal = (pkIdx0 != pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
            if( i < sp.optInTimePeriod ) {
               sumChange += Math.abs(tempReal - prev);
               if( tempReal > highest ) {
                  highest = tempReal;
               }
               if( tempReal < lowest ) {
                  lowest = tempReal;
               }
            }
            prev = tempReal;
         }
         /* A fresh sum of non-negative magnitudes is exactly zero only on an
          * exactly flat window, which forces highest-lowest to zero too. Guard on
          * exact zero, never an epsilon band: a band carries the quote unit and
          * zeroes the filter for anything priced under it (issue #253).
          */
         if( sumChange > 0.0 ) {
            cur_outReal = (highest - lowest) / sumChange;
         } else {
            cur_outReal = 0.0;
         }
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
       * on. Buffers are copied and sub-streams cloned recursively.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public VhfStream clone() {
         return new VhfStream(this);
      }
   }
   private static void vhfStepImpl( VhfStream sp, double inReal )
   {
      int i;
      double highest;
      double lowest;
      double sumChange;
      double prev;
      double tempReal;
      sp.win_i_inReal[sp.winPos_i] = inReal;
      /* The two windows are NOT co-terminal: the extrema span the
       * optInTimePeriod newest closes, while the optInTimePeriod changes reach
       * one bar further back. That is what makes the lookback optInTimePeriod
       * rather than optInTimePeriod-1.
       */
      highest = inReal;
      lowest = highest;
      prev = highest;
      sumChange = 0.0;
      for( i = sp.optInTimePeriod; i >= 0; i -= 1 ) {
         tempReal = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
         if( i < sp.optInTimePeriod ) {
            sumChange += Math.abs(tempReal - prev);
            if( tempReal > highest ) {
               highest = tempReal;
            }
            if( tempReal < lowest ) {
               lowest = tempReal;
            }
         }
         prev = tempReal;
      }
      /* A fresh sum of non-negative magnitudes is exactly zero only on an
       * exactly flat window, which forces highest-lowest to zero too. Guard on
       * exact zero, never an epsilon band: a band carries the quote unit and
       * zeroes the filter for anything priced under it (issue #253).
       */
      if( sumChange > 0.0 ) {
         sp.cur_outReal = (highest - lowest) / sumChange;
      } else {
         sp.cur_outReal = 0.0;
      }
      sp.winPos_i = sp.winPos_i + 1;
      if( sp.winPos_i >= sp.winCap_i ) {
         sp.winPos_i = 0;
      }
   }
   private RetCode vhfOpenImpl( VhfStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      int today;
      int outIdx;
      int lookbackTotal;
      int i = 0;
      double highest = 0;
      double lowest = 0;
      double sumChange = 0;
      double prev = 0;
      double tempReal = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 28;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      outBegIdx.value = 0;
      outNBElement.value = 0;
      lookbackTotal = vhfLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      /* Make sure there is still something to evaluate. */
      if( startIdx > endIdx ) {
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outIdx = 0;
      today = startIdx;
      while( today <= endIdx ) {
         /* The two windows are NOT co-terminal: the extrema span the
          * optInTimePeriod newest closes, while the optInTimePeriod changes reach
          * one bar further back. That is what makes the lookback optInTimePeriod
          * rather than optInTimePeriod-1.
          */
         highest = inReal[today];
         lowest = highest;
         prev = highest;
         sumChange = 0.0;
         for( i = optInTimePeriod; i >= 0; i -= 1 ) {
            tempReal = inReal[today - i];
            if( i < optInTimePeriod ) {
               sumChange += Math.abs(tempReal - prev);
               if( tempReal > highest ) {
                  highest = tempReal;
               }
               if( tempReal < lowest ) {
                  lowest = tempReal;
               }
            }
            prev = tempReal;
         }
         /* A fresh sum of non-negative magnitudes is exactly zero only on an
          * exactly flat window, which forces highest-lowest to zero too. Guard on
          * exact zero, never an epsilon band: a band carries the quote unit and
          * zeroes the filter for anything priced under it (issue #253).
          */
         if( sumChange > 0.0 ) {
            outReal[outIdx * outStride] = (highest - lowest) / sumChange;
         } else {
            outReal[outIdx * outStride] = 0.0;
         }
         outIdx += 1;
         today += 1;
      }
      outBegIdx.value = startIdx;
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_i = (int)(optInTimePeriod + 1);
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
   /* vhfOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   VhfStream vhfOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      VhfStream sp = new VhfStream();
      RetCode retCode = vhfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("VHF openAndFill", inReal.length, startIdx, vhfLookback(optInTimePeriod));
      }
      throw streamFailure("VHF openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind vhfOpen (composition seam). */
   VhfStream vhfOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      VhfStream sp = new VhfStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = vhfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("VHF open", inReal.length, startIdx, vhfLookback(optInTimePeriod));
      }
      throw streamFailure("VHF open", retCode);
   }
   /**
    * Open a live VHF stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#vhf} at that bar.
    * <p>The history must hold at least {@code vhfLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public VhfStream vhfOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("VHF open", "inReal", inReal);
      requireHistory("VHF open", inReal.length);
      return vhfOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#vhfOpen} that also fills the output array(s) bit-identically
    * to {@link Core#vhf} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link VhfStream#outRange()}.
    */
   public VhfStream vhfOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("VHF openAndFill", "inReal", inReal);
      requireHistory("VHF openAndFill", inReal.length);
      int guardOutLen = openFillCount("VHF openAndFill", inReal.length, vhfLookback(optInTimePeriod));
      requireLength("VHF openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("VHF openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return vhfOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
