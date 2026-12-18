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
 *  090426 MF,CC  First version (issue #368).
 *  092226 MF,CC  O(1) read, binary search from 256 values, one shift per bar (issue #435).
 *  092326 MF,CC  Branchless update kernels, merge-sorted first window (issue #435).
 *  092426 MF,CC  Rust stream tier takes the branchless kernels too (issue #439).
 *  092426 MF,CC  Default period 100, and stack buffers sized to it (issue #437).
 */

/* Using percentile_ALT1 for TA_ALT={ALL_API,JAVA} */

   /**
    * Number of leading input bars {@link Core#percentile} consumes before it
    * can produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the trailing window (default 100;
    *        range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInPercentile Percentage position within the sorted window
    *        (default 50; range 0..100; {@link Core#REAL_DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int percentileLookback( int optInTimePeriod, double optInPercentile )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return -1;
      }
      if( optInPercentile == REAL_DEFAULT ) {
         optInPercentile = 5e1;
      } else if( !(optInPercentile >= 0e0 && optInPercentile <= 1e2) ) {
         return -1;
      }
      return optInTimePeriod - 1 ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#percentile}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the trailing window (default 100;
    *        range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInPercentile Percentage position within the sorted window
    *        (default 50; range 0..100; {@link Core#REAL_DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int percentileDisplayShift( int optInTimePeriod, double optInPercentile, int outputIdx )
   {
      if( percentileLookback( optInTimePeriod, optInPercentile ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode percentileImpl( int startIdx,
                           int endIdx,
                           double inReal[],
                           int optInTimePeriod,
                           double optInPercentile,
                           MInteger outBegIdx,
                           MInteger outNBElement,
                           double outReal[] )
   {
      double newValue;
      double oldValue;
      double result;
      int lookbackTotal;
      int outIdx;
      int i;
      int j;
      int pos;
      int nbSorted;
      int rank;
      int lo;
      int hi;
      int mid;
      double[] ring;
      int ring_Idx = 0;
      int maxIdx_ring;
      double[] sorted;
      int sorted_Idx = 0;
      int maxIdx_sorted;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInPercentile == REAL_DEFAULT ) {
         optInPercentile = 5e1;
      } else if( !(optInPercentile >= 0e0 && optInPercentile <= 1e2) ) {
         return RetCode.BAD_PARAM;
      }
      /* The window is carried twice: "ring" by age, "sorted" by value. */
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ring = new double[optInTimePeriod];
      maxIdx_ring = (optInTimePeriod)-1;
      ring_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sorted = new double[optInTimePeriod];
      maxIdx_sorted = (optInTimePeriod)-1;
      sorted_Idx = 0;
      /* Never read: set so two handles opened over the same bars hold the same
       * state.
       */
      sorted[lookbackTotal] = 0.0;
      /* Keep the multiply left of the divide. (P*n)/100 reproduces exact integer
       * arithmetic; P/100 is inexact in binary64 and lands the product just above
       * an integer, one order statistic too high, at exactly the round
       * percentages a caller types.
       */
      rank = (int)Math.ceil(optInPercentile * (double)optInTimePeriod / 100.0);
      if( rank < 1 ) {
         rank = 1;
      }
      if( rank > optInTimePeriod ) {
         rank = optInTimePeriod;
      }
      nbSorted = 0;
      i = startIdx - lookbackTotal;
      while( i < startIdx ) {
         newValue = inReal[i];
         j = nbSorted;
         while( j > 0 && sorted[j - 1] > newValue ) {
            sorted[j] = sorted[j - 1];
            j -= 1;
         }
         sorted[j] = newValue;
         nbSorted += 1;
         ring[ring_Idx] = newValue;
         i += 1;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
      }
      /* Both scratch buffers hold copies and inReal is never read below i, so
       * inReal and outReal may be the same buffer.
       *
       * Every buffer store sits BELOW the output store: deriving the whole answer
       * read-only above it is what lets the streaming peek frame drop the state
       * update.
       */
      outIdx = 0;
      do {
         newValue = inReal[i];
         /* The full window is the retained values with newValue inserted after
          * its equals, so its rank-th value is newValue clamped to
          * [sorted[rank-2], sorted[rank-1]]: a tie with the upper bound yields
          * sorted[rank-1], a tie with the lower bound yields newValue. Spelled as
          * selects, not branches: which side wins is a coin flip.
          */
         result = newValue;
         if( rank <= lookbackTotal ) {
            result = (result < sorted[rank - 1]) ? result : sorted[rank - 1];
         }
         if( rank > 1 ) {
            result = (result < sorted[rank - 2]) ? sorted[rank - 2] : result;
         }
         outReal[outIdx] = result;
         outIdx += 1;
         /* pos counts the retained values <= newValue and j is the first retained
          * value >= oldValue. Below 256 values a linear scan beats a binary
          * search: one mispredicted loop exit costs less than log2(n)
          * unpredictable halvings. From 64 values the scan steps 4 at a time
          * first, which is what pays for that step's own mispredicted exit.
          *
          * Keep every run of equal values in age order (newValue goes after its
          * equals): the oldest of a run is then the departing value bit for bit,
          * which is what keeps -0.0 and 0.0 apart. Inserting before the equals
          * instead changes no value but flips the sign of some zero outputs.
          */
         ring[ring_Idx] = newValue;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
         oldValue = ring[ring_Idx];
         if( lookbackTotal < 256 ) {
            pos = 0;
            if( lookbackTotal >= 64 ) {
               while( pos + 4 <= lookbackTotal && sorted[pos + 3] <= newValue ) {
                  pos += 4;
               }
            }
            while( pos < lookbackTotal && sorted[pos] <= newValue ) {
               pos += 1;
            }
            j = 0;
            if( lookbackTotal >= 64 ) {
               while( j + 4 <= lookbackTotal && sorted[j + 3] < oldValue ) {
                  j += 4;
               }
            }
            while( j < lookbackTotal && sorted[j] < oldValue ) {
               j += 1;
            }
         } else {
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] <= newValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            pos = lo;
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] < oldValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            j = lo;
         }
         /* Evict oldValue and place newValue with one shift of the slots between
          * them.
          */
         if( j < pos ) {
            while( j < pos - 1 ) {
               sorted[j] = sorted[j + 1];
               j += 1;
            }
            sorted[pos - 1] = newValue;
         } else {
            while( j > pos ) {
               sorted[j] = sorted[j - 1];
               j -= 1;
            }
            sorted[pos] = newValue;
         }
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   RetCode percentileImpl( int startIdx,
                           int endIdx,
                           float inReal[],
                           int optInTimePeriod,
                           double optInPercentile,
                           MInteger outBegIdx,
                           MInteger outNBElement,
                           double outReal[] )
   {
      double newValue;
      double oldValue;
      double result;
      int lookbackTotal;
      int outIdx;
      int i;
      int j;
      int pos;
      int nbSorted;
      int rank;
      int lo;
      int hi;
      int mid;
      double[] ring;
      int ring_Idx = 0;
      int maxIdx_ring;
      double[] sorted;
      int sorted_Idx = 0;
      int maxIdx_sorted;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInPercentile == REAL_DEFAULT ) {
         optInPercentile = 5e1;
      } else if( !(optInPercentile >= 0e0 && optInPercentile <= 1e2) ) {
         return RetCode.BAD_PARAM;
      }
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ring = new double[optInTimePeriod];
      maxIdx_ring = (optInTimePeriod)-1;
      ring_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sorted = new double[optInTimePeriod];
      maxIdx_sorted = (optInTimePeriod)-1;
      sorted_Idx = 0;
      sorted[lookbackTotal] = 0.0;
      rank = (int)Math.ceil(optInPercentile * (double)optInTimePeriod / 100.0);
      if( rank < 1 ) {
         rank = 1;
      }
      if( rank > optInTimePeriod ) {
         rank = optInTimePeriod;
      }
      nbSorted = 0;
      i = startIdx - lookbackTotal;
      while( i < startIdx ) {
         newValue = (double)inReal[i];
         j = nbSorted;
         while( j > 0 && sorted[j - 1] > newValue ) {
            sorted[j] = sorted[j - 1];
            j -= 1;
         }
         sorted[j] = newValue;
         nbSorted += 1;
         ring[ring_Idx] = newValue;
         i += 1;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
      }
      outIdx = 0;
      do {
         newValue = (double)inReal[i];
         result = newValue;
         if( rank <= lookbackTotal ) {
            result = (result < sorted[rank - 1]) ? result : sorted[rank - 1];
         }
         if( rank > 1 ) {
            result = (result < sorted[rank - 2]) ? sorted[rank - 2] : result;
         }
         outReal[outIdx] = result;
         outIdx += 1;
         ring[ring_Idx] = newValue;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
         oldValue = ring[ring_Idx];
         if( lookbackTotal < 256 ) {
            pos = 0;
            if( lookbackTotal >= 64 ) {
               while( pos + 4 <= lookbackTotal && sorted[pos + 3] <= newValue ) {
                  pos += 4;
               }
            }
            while( pos < lookbackTotal && sorted[pos] <= newValue ) {
               pos += 1;
            }
            j = 0;
            if( lookbackTotal >= 64 ) {
               while( j + 4 <= lookbackTotal && sorted[j + 3] < oldValue ) {
                  j += 4;
               }
            }
            while( j < lookbackTotal && sorted[j] < oldValue ) {
               j += 1;
            }
         } else {
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] <= newValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            pos = lo;
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] < oldValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            j = lo;
         }
         if( j < pos ) {
            while( j < pos - 1 ) {
               sorted[j] = sorted[j + 1];
               j += 1;
            }
            sorted[pos - 1] = newValue;
         } else {
            while( j > pos ) {
               sorted[j] = sorted[j - 1];
               j -= 1;
            }
            sorted[pos] = newValue;
         }
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * Rolling percentile by the nearest-rank method: sort the trailing window
    * ascending and report the value whose 1-based ordinal rank is the P-th
    * percentile of the window size. The result is always a value that actually
    * occurred in the window, never an interpolation, so it stays on the price
    * scale and never invents a level the series never traded at. At P = 50 with
    * an odd window it is the rolling median; at the extremes it degenerates to
    * the rolling minimum and maximum.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/percentile">ta-lib.org/functions/percentile</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The nearest-rank method is one of several incompatible percentile conventions. The linear-interpolation family (Hyndman &amp; Fan type 7, the default of most statistical packages, and TradingView's {@code ta.percentile_linear_interpolation}) reports a weighted blend of two neighbouring order statistics and can emit a value that never occurred. That is a different indicator, not a mode of this one: PERCENTILE's parameter list is fixed at a window and a percentage, and a method selector cannot be appended to it later without changing the function's arity.</li>
    * <li>A tail percentile rests on the few values beyond it: at N = 30, P = 95 is the second-largest value in the window. For a stable estimate keep about ten values beyond the percentile, N ≥ 1000 / min(P, 100 − P): 100 bars at P = 10 or 90, 200 at P = 5 or 95.</li>
    * <li>Every input value in the window must be finite. A NaN makes every comparison against it false, which breaks the ordering the rank index is read from.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#percentileLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series to take the percentile of.
    * @param optInTimePeriod Number of bars in the trailing window (default 100;
    *        range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInPercentile Percentage position within the sorted window
    *        (default 50; range 0..100; {@link Core#REAL_DEFAULT} selects the default).
    * @param outReal The value at the requested rank within the trailing window.
    *        Must hold at least
    *        {@code endIdx - max(startIdx, percentileLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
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
    * @see Core#min
    * @see Core#max
    * @see Core#medprice
    * @see Core#stddev
    */
   public OutRange percentile( int startIdx,
                               int endIdx,
                               double inReal[],
                               int optInTimePeriod,
                               double optInPercentile,
                               double outReal[] )
   {
      requireIndexRange("PERCENTILE", startIdx, endIdx);
      int guardStart = clampedStart("PERCENTILE", startIdx, percentileLookback(optInTimePeriod, optInPercentile));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("PERCENTILE", "inReal", inReal, guardInLen);
      requireLength("PERCENTILE", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = percentileImpl(startIdx, endIdx, inReal, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("PERCENTILE", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Rolling percentile by the nearest-rank method: sort the trailing window
    * ascending and report the value whose 1-based ordinal rank is the P-th
    * percentile of the window size. The result is always a value that actually
    * occurred in the window, never an interpolation, so it stays on the price
    * scale and never invents a level the series never traded at. At P = 50 with
    * an odd window it is the rolling median; at the extremes it degenerates to
    * the rolling minimum and maximum.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/percentile">ta-lib.org/functions/percentile</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>The nearest-rank method is one of several incompatible percentile conventions. The linear-interpolation family (Hyndman &amp; Fan type 7, the default of most statistical packages, and TradingView's {@code ta.percentile_linear_interpolation}) reports a weighted blend of two neighbouring order statistics and can emit a value that never occurred. That is a different indicator, not a mode of this one: PERCENTILE's parameter list is fixed at a window and a percentage, and a method selector cannot be appended to it later without changing the function's arity.</li>
    * <li>A tail percentile rests on the few values beyond it: at N = 30, P = 95 is the second-largest value in the window. For a stable estimate keep about ten values beyond the percentile, N ≥ 1000 / min(P, 100 − P): 100 bars at P = 10 or 90, 200 at P = 5 or 95.</li>
    * <li>Every input value in the window must be finite. A NaN makes every comparison against it false, which breaks the ordering the rank index is read from.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#percentileLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source series to take the percentile of.
    * @param optInTimePeriod Number of bars in the trailing window (default 100;
    *        range 2..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInPercentile Percentage position within the sorted window
    *        (default 50; range 0..100; {@link Core#REAL_DEFAULT} selects the default).
    * @param outReal The value at the requested rank within the trailing window.
    *        Must hold at least
    *        {@code endIdx - max(startIdx, percentileLookback(...)) + 1} values, and
    *        never be empty: an empty array is an absent output.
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
    * @see Core#min
    * @see Core#max
    * @see Core#medprice
    * @see Core#stddev
    */
   public OutRange percentile( int startIdx,
                               int endIdx,
                               float inReal[],
                               int optInTimePeriod,
                               double optInPercentile,
                               double outReal[] )
   {
      requireIndexRange("PERCENTILE", startIdx, endIdx);
      int guardStart = clampedStart("PERCENTILE", startIdx, percentileLookback(optInTimePeriod, optInPercentile));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("PERCENTILE", "inReal", inReal, guardInLen);
      requireLength("PERCENTILE", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = percentileImpl(startIdx, endIdx, inReal, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("PERCENTILE", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

/* Using percentile_ALT1 for TA_ALT={ALL_API,JAVA} */

   /**
    * A live PERCENTILE stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#percentile} over the same series.
    * Open with {@link Core#percentileOpen}; there is no close — the handle is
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
   public static final class PercentileStream {
      private Core core;
      private int optInTimePeriod;
      private double optInPercentile;
      private int lookbackTotal;
      private int rank;
      private int ring_Idx;
      private int maxIdx_ring;
      private int sorted_Idx;
      private int maxIdx_sorted;
      private double[] cb_ring;
      private double[] cb_sorted;
      private double cur_outReal;
      private int outRangeBegIdx;
      private int outRangeCount;

      private PercentileStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#percentile} reports over the same bars: the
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
            throw failure("PERCENTILE advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.outRangeCount++;
      }

      private PercentileStream( PercentileStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInPercentile = other.optInPercentile;
         this.lookbackTotal = other.lookbackTotal;
         this.rank = other.rank;
         this.ring_Idx = other.ring_Idx;
         this.maxIdx_ring = other.maxIdx_ring;
         this.sorted_Idx = other.sorted_Idx;
         this.maxIdx_sorted = other.maxIdx_sorted;
         this.cb_ring = other.cb_ring.clone();
         this.cb_sorted = other.cb_sorted.clone();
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
            throw failure("PERCENTILE update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("PERCENTILE update", "inReal");
         core.percentileStepImpl(this, inReal);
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
            throw nonFiniteBar("PERCENTILE peek", "inReal");
         PercentileStream sp = this;
         double newValue;
         double result;
         double cur_outReal;
         newValue = inReal;
         /* The full window is the retained values with newValue inserted after
          * its equals, so its rank-th value is newValue clamped to
          * [sorted[rank-2], sorted[rank-1]]: a tie with the upper bound yields
          * sorted[rank-1], a tie with the lower bound yields newValue. Spelled as
          * selects, not branches: which side wins is a coin flip.
          */
         result = newValue;
         if( sp.rank <= sp.lookbackTotal ) {
            result = (result < sp.cb_sorted[sp.rank - 1]) ? result : sp.cb_sorted[sp.rank - 1];
         }
         if( sp.rank > 1 ) {
            result = (result < sp.cb_sorted[sp.rank - 2]) ? sp.cb_sorted[sp.rank - 2] : result;
         }
         cur_outReal = result;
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
      public PercentileStream clone() {
         return new PercentileStream(this);
      }
   }
   private void percentileStepImpl( PercentileStream sp, double inReal )
   {
      double newValue;
      double oldValue;
      double result;
      int j;
      int pos;
      int lo;
      int hi;
      int mid;
      newValue = inReal;
      /* The full window is the retained values with newValue inserted after
       * its equals, so its rank-th value is newValue clamped to
       * [sorted[rank-2], sorted[rank-1]]: a tie with the upper bound yields
       * sorted[rank-1], a tie with the lower bound yields newValue. Spelled as
       * selects, not branches: which side wins is a coin flip.
       */
      result = newValue;
      if( sp.rank <= sp.lookbackTotal ) {
         result = (result < sp.cb_sorted[sp.rank - 1]) ? result : sp.cb_sorted[sp.rank - 1];
      }
      if( sp.rank > 1 ) {
         result = (result < sp.cb_sorted[sp.rank - 2]) ? sp.cb_sorted[sp.rank - 2] : result;
      }
      sp.cur_outReal = result;
      /* pos counts the retained values <= newValue and j is the first retained
       * value >= oldValue. Below 256 values a linear scan beats a binary
       * search: one mispredicted loop exit costs less than log2(n)
       * unpredictable halvings. From 64 values the scan steps 4 at a time
       * first, which is what pays for that step's own mispredicted exit.
       *
       * Keep every run of equal values in age order (newValue goes after its
       * equals): the oldest of a run is then the departing value bit for bit,
       * which is what keeps -0.0 and 0.0 apart. Inserting before the equals
       * instead changes no value but flips the sign of some zero outputs.
       */
      sp.cb_ring[sp.ring_Idx] = newValue;
      sp.ring_Idx = sp.ring_Idx + 1;
      if( sp.ring_Idx > sp.maxIdx_ring ) {
         sp.ring_Idx = 0;
      }
      oldValue = sp.cb_ring[sp.ring_Idx];
      if( sp.lookbackTotal < 256 ) {
         pos = 0;
         if( sp.lookbackTotal >= 64 ) {
            while( pos + 4 <= sp.lookbackTotal && sp.cb_sorted[pos + 3] <= newValue ) {
               pos += 4;
            }
         }
         while( pos < sp.lookbackTotal && sp.cb_sorted[pos] <= newValue ) {
            pos += 1;
         }
         j = 0;
         if( sp.lookbackTotal >= 64 ) {
            while( j + 4 <= sp.lookbackTotal && sp.cb_sorted[j + 3] < oldValue ) {
               j += 4;
            }
         }
         while( j < sp.lookbackTotal && sp.cb_sorted[j] < oldValue ) {
            j += 1;
         }
      } else {
         lo = 0;
         hi = sp.lookbackTotal;
         while( lo < hi ) {
            mid = (lo + hi) / 2;
            if( sp.cb_sorted[mid] <= newValue ) {
               lo = mid + 1;
            } else {
               hi = mid;
            }
         }
         pos = lo;
         lo = 0;
         hi = sp.lookbackTotal;
         while( lo < hi ) {
            mid = (lo + hi) / 2;
            if( sp.cb_sorted[mid] < oldValue ) {
               lo = mid + 1;
            } else {
               hi = mid;
            }
         }
         j = lo;
      }
      /* Evict oldValue and place newValue with one shift of the slots between
       * them.
       */
      if( j < pos ) {
         while( j < pos - 1 ) {
            sp.cb_sorted[j] = sp.cb_sorted[j + 1];
            j += 1;
         }
         sp.cb_sorted[pos - 1] = newValue;
      } else {
         while( j > pos ) {
            sp.cb_sorted[j] = sp.cb_sorted[j - 1];
            j -= 1;
         }
         sp.cb_sorted[pos] = newValue;
      }
   }
   private RetCode percentileOpenImpl( PercentileStream sp, double inReal[], int startIdx, int optInTimePeriod, double optInPercentile, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double newValue = 0;
      double oldValue = 0;
      double result = 0;
      int lookbackTotal;
      int outIdx;
      int i;
      int j = 0;
      int pos = 0;
      int nbSorted;
      int rank;
      int lo = 0;
      int hi = 0;
      int mid = 0;
      double[] ring;
      int ring_Idx = 0;
      int maxIdx_ring = 0;
      double[] sorted;
      int sorted_Idx = 0;
      int maxIdx_sorted = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInPercentile == REAL_DEFAULT ) {
         optInPercentile = 5e1;
      } else if( !(optInPercentile >= 0e0 && optInPercentile <= 1e2) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* The window is carried twice: "ring" by age, "sorted" by value. */
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ring = new double[optInTimePeriod];
      maxIdx_ring = (optInTimePeriod)-1;
      ring_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sorted = new double[optInTimePeriod];
      maxIdx_sorted = (optInTimePeriod)-1;
      sorted_Idx = 0;
      /* Never read: set so two handles opened over the same bars hold the same
       * state.
       */
      sorted[lookbackTotal] = 0.0;
      /* Keep the multiply left of the divide. (P*n)/100 reproduces exact integer
       * arithmetic; P/100 is inexact in binary64 and lands the product just above
       * an integer, one order statistic too high, at exactly the round
       * percentages a caller types.
       */
      rank = (int)Math.ceil(optInPercentile * (double)optInTimePeriod / 100.0);
      if( rank < 1 ) {
         rank = 1;
      }
      if( rank > optInTimePeriod ) {
         rank = optInTimePeriod;
      }
      nbSorted = 0;
      i = startIdx - lookbackTotal;
      while( i < startIdx ) {
         newValue = inReal[i];
         j = nbSorted;
         while( j > 0 && sorted[j - 1] > newValue ) {
            sorted[j] = sorted[j - 1];
            j -= 1;
         }
         sorted[j] = newValue;
         nbSorted += 1;
         ring[ring_Idx] = newValue;
         i += 1;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
      }
      /* Both scratch buffers hold copies and inReal is never read below i, so
       * inReal and outReal may be the same buffer.
       *
       * Every buffer store sits BELOW the output store: deriving the whole answer
       * read-only above it is what lets the streaming peek frame drop the state
       * update.
       */
      outIdx = 0;
      do {
         newValue = inReal[i];
         /* The full window is the retained values with newValue inserted after
          * its equals, so its rank-th value is newValue clamped to
          * [sorted[rank-2], sorted[rank-1]]: a tie with the upper bound yields
          * sorted[rank-1], a tie with the lower bound yields newValue. Spelled as
          * selects, not branches: which side wins is a coin flip.
          */
         result = newValue;
         if( rank <= lookbackTotal ) {
            result = (result < sorted[rank - 1]) ? result : sorted[rank - 1];
         }
         if( rank > 1 ) {
            result = (result < sorted[rank - 2]) ? sorted[rank - 2] : result;
         }
         outReal[outIdx * outStride] = result;
         outIdx += 1;
         /* pos counts the retained values <= newValue and j is the first retained
          * value >= oldValue. Below 256 values a linear scan beats a binary
          * search: one mispredicted loop exit costs less than log2(n)
          * unpredictable halvings. From 64 values the scan steps 4 at a time
          * first, which is what pays for that step's own mispredicted exit.
          *
          * Keep every run of equal values in age order (newValue goes after its
          * equals): the oldest of a run is then the departing value bit for bit,
          * which is what keeps -0.0 and 0.0 apart. Inserting before the equals
          * instead changes no value but flips the sign of some zero outputs.
          */
         ring[ring_Idx] = newValue;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
         oldValue = ring[ring_Idx];
         if( lookbackTotal < 256 ) {
            pos = 0;
            if( lookbackTotal >= 64 ) {
               while( pos + 4 <= lookbackTotal && sorted[pos + 3] <= newValue ) {
                  pos += 4;
               }
            }
            while( pos < lookbackTotal && sorted[pos] <= newValue ) {
               pos += 1;
            }
            j = 0;
            if( lookbackTotal >= 64 ) {
               while( j + 4 <= lookbackTotal && sorted[j + 3] < oldValue ) {
                  j += 4;
               }
            }
            while( j < lookbackTotal && sorted[j] < oldValue ) {
               j += 1;
            }
         } else {
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] <= newValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            pos = lo;
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] < oldValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            j = lo;
         }
         /* Evict oldValue and place newValue with one shift of the slots between
          * them.
          */
         if( j < pos ) {
            while( j < pos - 1 ) {
               sorted[j] = sorted[j + 1];
               j += 1;
            }
            sorted[pos - 1] = newValue;
         } else {
            while( j > pos ) {
               sorted[j] = sorted[j - 1];
               j -= 1;
            }
            sorted[pos] = newValue;
         }
         i += 1;
      } while( i <= endIdx );
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capCb_ring = maxIdx_ring + 1;
      if( capCb_ring > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_sorted = maxIdx_sorted + 1;
      if( capCb_sorted > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInPercentile = optInPercentile;
      sp.lookbackTotal = lookbackTotal;
      sp.rank = rank;
      sp.ring_Idx = ring_Idx;
      sp.maxIdx_ring = maxIdx_ring;
      sp.sorted_Idx = sorted_Idx;
      sp.maxIdx_sorted = maxIdx_sorted;
      sp.cb_ring = ring;
      sp.cb_sorted = sorted;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   private RetCode percentileOpenSinkFrame( PercentileStream sp, double inReal[], int startIdx, int optInTimePeriod, double optInPercentile, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      double newValue;
      double oldValue;
      double result;
      int lookbackTotal;
      int outIdx;
      int i;
      int j;
      int pos;
      int nbSorted;
      int rank;
      int lo = 0;
      int hi = 0;
      int mid = 0;
      double[] ring;
      int ring_Idx = 0;
      int maxIdx_ring = 0;
      double[] sorted;
      int sorted_Idx = 0;
      int maxIdx_sorted = 0;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 100;
      } else if( optInTimePeriod < 2 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInPercentile == REAL_DEFAULT ) {
         optInPercentile = 5e1;
      } else if( !(optInPercentile >= 0e0 && optInPercentile <= 1e2) ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      /* The window is carried twice: "ring" by age, "sorted" by value. */
      lookbackTotal = optInTimePeriod - 1;
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      ring = new double[optInTimePeriod];
      maxIdx_ring = (optInTimePeriod)-1;
      ring_Idx = 0;
      if( optInTimePeriod < 1 ) return RetCode.INTERNAL_ERROR;
      sorted = new double[optInTimePeriod];
      maxIdx_sorted = (optInTimePeriod)-1;
      sorted_Idx = 0;
      /* Never read: set so two handles opened over the same bars hold the same
       * state.
       */
      sorted[lookbackTotal] = 0.0;
      /* Keep the multiply left of the divide. (P*n)/100 reproduces exact integer
       * arithmetic; P/100 is inexact in binary64 and lands the product just above
       * an integer, one order statistic too high, at exactly the round
       * percentages a caller types.
       */
      rank = (int)Math.ceil(optInPercentile * (double)optInTimePeriod / 100.0);
      if( rank < 1 ) {
         rank = 1;
      }
      if( rank > optInTimePeriod ) {
         rank = optInTimePeriod;
      }
      nbSorted = 0;
      i = startIdx - lookbackTotal;
      while( i < startIdx ) {
         newValue = inReal[i];
         j = nbSorted;
         while( j > 0 && sorted[j - 1] > newValue ) {
            sorted[j] = sorted[j - 1];
            j -= 1;
         }
         sorted[j] = newValue;
         nbSorted += 1;
         ring[ring_Idx] = newValue;
         i += 1;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
      }
      /* Both scratch buffers hold copies and inReal is never read below i, so
       * inReal and outReal may be the same buffer.
       *
       * Every buffer store sits BELOW the output store: deriving the whole answer
       * read-only above it is what lets the streaming peek frame drop the state
       * update.
       */
      outIdx = 0;
      while( i < endIdx ) {
         newValue = inReal[i];
         /* The full window is the retained values with newValue inserted after
          * its equals, so its rank-th value is newValue clamped to
          * [sorted[rank-2], sorted[rank-1]]: a tie with the upper bound yields
          * sorted[rank-1], a tie with the lower bound yields newValue. Spelled as
          * selects, not branches: which side wins is a coin flip.
          */
         result = newValue;
         if( rank <= lookbackTotal ) {
            result = (result < sorted[rank - 1]) ? result : sorted[rank - 1];
         }
         if( rank > 1 ) {
            result = (result < sorted[rank - 2]) ? sorted[rank - 2] : result;
         }
         outIdx += 1;
         /* pos counts the retained values <= newValue and j is the first retained
          * value >= oldValue. Below 256 values a linear scan beats a binary
          * search: one mispredicted loop exit costs less than log2(n)
          * unpredictable halvings. From 64 values the scan steps 4 at a time
          * first, which is what pays for that step's own mispredicted exit.
          *
          * Keep every run of equal values in age order (newValue goes after its
          * equals): the oldest of a run is then the departing value bit for bit,
          * which is what keeps -0.0 and 0.0 apart. Inserting before the equals
          * instead changes no value but flips the sign of some zero outputs.
          */
         ring[ring_Idx] = newValue;
         ring_Idx++;
         if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
         oldValue = ring[ring_Idx];
         if( lookbackTotal < 256 ) {
            pos = 0;
            if( lookbackTotal >= 64 ) {
               while( pos + 4 <= lookbackTotal && sorted[pos + 3] <= newValue ) {
                  pos += 4;
               }
            }
            while( pos < lookbackTotal && sorted[pos] <= newValue ) {
               pos += 1;
            }
            j = 0;
            if( lookbackTotal >= 64 ) {
               while( j + 4 <= lookbackTotal && sorted[j + 3] < oldValue ) {
                  j += 4;
               }
            }
            while( j < lookbackTotal && sorted[j] < oldValue ) {
               j += 1;
            }
         } else {
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] <= newValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            pos = lo;
            lo = 0;
            hi = lookbackTotal;
            while( lo < hi ) {
               mid = (lo + hi) / 2;
               if( sorted[mid] < oldValue ) {
                  lo = mid + 1;
               } else {
                  hi = mid;
               }
            }
            j = lo;
         }
         /* Evict oldValue and place newValue with one shift of the slots between
          * them.
          */
         if( j < pos ) {
            while( j < pos - 1 ) {
               sorted[j] = sorted[j + 1];
               j += 1;
            }
            sorted[pos - 1] = newValue;
         } else {
            while( j > pos ) {
               sorted[j] = sorted[j - 1];
               j -= 1;
            }
            sorted[pos] = newValue;
         }
         i += 1;
      }
      newValue = inReal[i];
      /* The full window is the retained values with newValue inserted after
       * its equals, so its rank-th value is newValue clamped to
       * [sorted[rank-2], sorted[rank-1]]: a tie with the upper bound yields
       * sorted[rank-1], a tie with the lower bound yields newValue. Spelled as
       * selects, not branches: which side wins is a coin flip.
       */
      result = newValue;
      if( rank <= lookbackTotal ) {
         result = (result < sorted[rank - 1]) ? result : sorted[rank - 1];
      }
      if( rank > 1 ) {
         result = (result < sorted[rank - 2]) ? sorted[rank - 2] : result;
      }
      outReal[0] = result;
      outIdx += 1;
      /* pos counts the retained values <= newValue and j is the first retained
       * value >= oldValue. Below 256 values a linear scan beats a binary
       * search: one mispredicted loop exit costs less than log2(n)
       * unpredictable halvings. From 64 values the scan steps 4 at a time
       * first, which is what pays for that step's own mispredicted exit.
       *
       * Keep every run of equal values in age order (newValue goes after its
       * equals): the oldest of a run is then the departing value bit for bit,
       * which is what keeps -0.0 and 0.0 apart. Inserting before the equals
       * instead changes no value but flips the sign of some zero outputs.
       */
      ring[ring_Idx] = newValue;
      ring_Idx++;
      if( ring_Idx > maxIdx_ring ) { ring_Idx = 0; }
      oldValue = ring[ring_Idx];
      if( lookbackTotal < 256 ) {
         pos = 0;
         if( lookbackTotal >= 64 ) {
            while( pos + 4 <= lookbackTotal && sorted[pos + 3] <= newValue ) {
               pos += 4;
            }
         }
         while( pos < lookbackTotal && sorted[pos] <= newValue ) {
            pos += 1;
         }
         j = 0;
         if( lookbackTotal >= 64 ) {
            while( j + 4 <= lookbackTotal && sorted[j + 3] < oldValue ) {
               j += 4;
            }
         }
         while( j < lookbackTotal && sorted[j] < oldValue ) {
            j += 1;
         }
      } else {
         lo = 0;
         hi = lookbackTotal;
         while( lo < hi ) {
            mid = (lo + hi) / 2;
            if( sorted[mid] <= newValue ) {
               lo = mid + 1;
            } else {
               hi = mid;
            }
         }
         pos = lo;
         lo = 0;
         hi = lookbackTotal;
         while( lo < hi ) {
            mid = (lo + hi) / 2;
            if( sorted[mid] < oldValue ) {
               lo = mid + 1;
            } else {
               hi = mid;
            }
         }
         j = lo;
      }
      /* Evict oldValue and place newValue with one shift of the slots between
       * them.
       */
      if( j < pos ) {
         while( j < pos - 1 ) {
            sorted[j] = sorted[j + 1];
            j += 1;
         }
         sorted[pos - 1] = newValue;
      } else {
         while( j > pos ) {
            sorted[j] = sorted[j - 1];
            j -= 1;
         }
         sorted[pos] = newValue;
      }
      i += 1;
      outNBElement.value = outIdx;
      outBegIdx.value = startIdx;
      /* Capture the live batch state into the handle. */
      int capCb_ring = maxIdx_ring + 1;
      if( capCb_ring > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      int capCb_sorted = maxIdx_sorted + 1;
      if( capCb_sorted > historyLen + 1 ) {
         return RetCode.INTERNAL_ERROR;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInPercentile = optInPercentile;
      sp.lookbackTotal = lookbackTotal;
      sp.rank = rank;
      sp.ring_Idx = ring_Idx;
      sp.maxIdx_ring = maxIdx_ring;
      sp.sorted_Idx = sorted_Idx;
      sp.maxIdx_sorted = maxIdx_sorted;
      sp.cb_ring = ring;
      sp.cb_sorted = sorted;
      sp.cur_outReal = outReal[0];
      return RetCode.SUCCESS;
   }
   /* percentileOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   PercentileStream percentileOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, double optInPercentile, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      PercentileStream sp = new PercentileStream(this);
      RetCode retCode = percentileOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("PERCENTILE openAndFill", inReal.length, startIdx, percentileLookback(optInTimePeriod, optInPercentile));
      }
      throw streamFailure("PERCENTILE openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind percentileOpen (composition seam). */
   PercentileStream percentileOpenInternal( double inReal[], int startIdx, int optInTimePeriod, double optInPercentile )
   {
      PercentileStream sp = new PercentileStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = percentileOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, sink_outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.outRangeCount = outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("PERCENTILE open", inReal.length, startIdx, percentileLookback(optInTimePeriod, optInPercentile));
      }
      throw streamFailure("PERCENTILE open", retCode);
   }
   /**
    * Open a live PERCENTILE stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#percentile} at that bar.
    * <p>The history must hold at least {@code percentileLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link Core#REAL_DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public PercentileStream percentileOpen( double inReal[], int optInTimePeriod, double optInPercentile )
   {
      requireArgument("PERCENTILE open", "inReal", inReal);
      requireHistory("PERCENTILE open", inReal.length);
      return percentileOpenInternal(inReal, 0, optInTimePeriod, optInPercentile);
   }
   /**
    * {@link Core#percentileOpen} that also fills the output array(s) bit-identically
    * to {@link Core#percentile} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link PercentileStream#outRange()}.
    */
   public PercentileStream percentileOpenAndFill( double inReal[], int optInTimePeriod, double optInPercentile, double outReal[] )
   {
      requireArgument("PERCENTILE openAndFill", "inReal", inReal);
      requireHistory("PERCENTILE openAndFill", inReal.length);
      int guardOutLen = openFillCount("PERCENTILE openAndFill", inReal.length, percentileLookback(optInTimePeriod, optInPercentile));
      requireLength("PERCENTILE openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("PERCENTILE openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return percentileOpenAndFillInternal(inReal, 0, optInTimePeriod, optInPercentile, outBegIdx, outNBElement, outReal);
   }
