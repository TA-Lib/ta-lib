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
 *  090426 MF,CC  Initial version (#347).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122226 MF,CC  Fix #690. Faster: each output from the one two bars back.
 */

/* Using zlema_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

   /**
    * Number of leading input bars {@link Core#zlema} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Number of bars in the exponential average; the
    *        de-lag distance derives from it (default 30; range 1..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int zlemaLookback( int optInTimePeriod )
   {
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return -1;
      }
      /* ZLEMA owns no TA_FUNC_UNST_ id. It borrows EMA's through this call, which
       * is why zlema.yaml must not declare `unstable_period`.
       */
      return (optInTimePeriod - 1) / 2 + emaLookback(optInTimePeriod) ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#zlema}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Number of bars in the exponential average; the
    *        de-lag distance derives from it (default 30; range 1..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int zlemaDisplayShift( int optInTimePeriod, int outputIdx )
   {
      if( zlemaLookback( optInTimePeriod ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode zlemaImpl( int startIdx,
                      int endIdx,
                      double inReal[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      double prevMA;
      double emaBeta;
      double backMA;
      double emaBeta2;
      double held;
      double emaK;
      double emaBackK;
      double tempReal;
      double tempK;
      double newMA;
      int i;
      int today;
      int trailingIdx;
      int outIdx;
      int lag;
      int lookbackTotal;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
      lag = (optInTimePeriod - 1) / 2;
      lookbackTotal = zlemaLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         today = startIdx;
         while( today <= endIdx ) {
            outReal[outIdx++] = inReal[today++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         today = lag;
         prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
         today += 1;
         trailingIdx += 1;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         today = trailingIdx + lag;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
            today += 1;
            trailingIdx += 1;
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      backMA = emaBeta * 0.0;
      while( today <= startIdx ) {
         tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         today += 1;
         trailingIdx += 1;
      }
      outReal[0] = prevMA;
      outIdx = 1;
      while( today < endIdx ) {
         tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = 2.0 * inReal[today + 1] - inReal[trailingIdx + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         outReal[outIdx] = backMA;
         outReal[outIdx + 1] = prevMA;
         outIdx += 2;
         today += 2;
         trailingIdx += 2;
      }
      if( today <= endIdx ) {
         tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         outReal[outIdx++] = backMA;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   RetCode zlemaImpl( int startIdx,
                      int endIdx,
                      float inReal[],
                      int optInTimePeriod,
                      MInteger outBegIdx,
                      MInteger outNBElement,
                      double outReal[] )
   {
      double prevMA;
      double emaBeta;
      double backMA;
      double emaBeta2;
      double held;
      double emaK;
      double emaBackK;
      double tempReal;
      double tempK;
      double newMA;
      int i;
      int today;
      int trailingIdx;
      int outIdx;
      int lag;
      int lookbackTotal;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
      lag = (optInTimePeriod - 1) / 2;
      lookbackTotal = zlemaLookback(optInTimePeriod);
      if( startIdx < lookbackTotal ) {
         startIdx = lookbackTotal;
      }
      if( startIdx > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 ) {
         outBegIdx.value = startIdx;
         outIdx = 0;
         today = startIdx;
         while( today <= endIdx ) {
            outReal[outIdx++] = (double)inReal[today++];
         }
         outNBElement.value = outIdx;
         return RetCode.SUCCESS ;
      }
      outBegIdx.value = startIdx;
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         today = lag;
         prevMA = 2.0 * (double)inReal[today] - (double)inReal[trailingIdx];
         today += 1;
         trailingIdx += 1;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         today = trailingIdx + lag;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += 2.0 * (double)inReal[today] - (double)inReal[trailingIdx];
            today += 1;
            trailingIdx += 1;
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      backMA = emaBeta * 0.0;
      while( today <= startIdx ) {
         tempReal = 2.0 * (double)inReal[today] - (double)inReal[trailingIdx];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         today += 1;
         trailingIdx += 1;
      }
      outReal[0] = prevMA;
      outIdx = 1;
      while( today < endIdx ) {
         tempReal = 2.0 * (double)inReal[today] - (double)inReal[trailingIdx];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         held = emaBackK * tempReal;
         tempReal = 2.0 * (double)inReal[today + 1] - (double)inReal[trailingIdx + 1];
         tempK = emaK * tempReal;
         prevMA = Math.fma(emaBeta2, prevMA, held + tempK);
         held = emaBackK * tempReal;
         outReal[outIdx] = backMA;
         outReal[outIdx + 1] = prevMA;
         outIdx += 2;
         today += 2;
         trailingIdx += 2;
      }
      if( today <= endIdx ) {
         tempReal = 2.0 * (double)inReal[today] - (double)inReal[trailingIdx];
         tempK = emaK * tempReal;
         backMA = Math.fma(emaBeta2, backMA, held + tempK);
         outReal[outIdx++] = backMA;
      }
      outNBElement.value = outIdx;
      return RetCode.SUCCESS ;
   }
   /**
    * ZLEMA applies an <a
    * href="https://ta-lib.org/functions/ema">{@code EMA}</a> to de-lagged
    * prices so it responds to trend changes sooner than a standard EMA. The
    * Zero-Lag Exponential Moving Average feeds the EMA a series that
    * extrapolates price forward by the EMA's own lag, cancelling that lag to
    * first order. It tracks a trend far more closely than an EMA of the same
    * length, at the cost of overshooting sharp reversals — the extrapolation
    * keeps pushing in the old direction for a few bars. Read it as an EMA that
    * turns sooner: crossings of price and average, and changes in its slope,
    * arrive earlier than the equivalent EMA signal, and its overshoot after a
    * spike is a property of the filter rather than a move in the market. ZLEMA
    * is also selectable as a moving-average type ({@code TA_MAType_ZLEMA})
    * wherever an {@code optInMAType} parameter is accepted (<a
    * href="https://ta-lib.org/functions/ma">{@code MA}</a>, <a
    * href="https://ta-lib.org/functions/bbands">{@code BBANDS}</a>, <a
    * href="https://ta-lib.org/functions/stoch">{@code STOCH}</a>, <a
    * href="https://ta-lib.org/functions/macdext">{@code MACDEXT}</a>, ...).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/zlema">ta-lib.org/functions/zlema</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The paper this indicator is usually credited to describes a different filter.</b> Ehlers and Way's <i>Zero Lag (Well, Almost)</i> specifies an error-correcting EMA with a per-bar gain search; neither the de-lagged series nor the {@code (n-1)/2} lag appears anywhere in it. What TA-Lib ships here is the de-lagged-EMA construction published under the "zero lag" name by Tulip Indicators, pandas-ta, TradingView Pine and others, for which no primary source is traceable.</li>
    * <li>{@code lag} <b>truncates</b>: {@code Integer((n-1)/2)}. For an even period that is one bar shorter than the round-to-nearest convention some descriptions use, which moves the whole line, not just its warm-up. Tulip Indicators, pandas-ta and Pine all truncate. R's TTR instead takes the lag as {@code (n+1)/2} without truncating, and for an even period interpolates between the two bars either side of it: a de-lag one to one and a half bars longer than this one, so its line stays apart from these values however long the series runs.</li>
    * <li>The de-lag is computed as {@code 2 * Price - Price[lag]} in one rounding, rather than the algebraically equal {@code Price + (Price - Price[lag])} that Tulip Indicators, TradingView Pine and the Wikipedia statement use. The second form's extra rounding is one unit in the last place of the larger price — negligible against the de-lagged value, except where that value nearly cancels. When price is near double its value {@code lag} bars ago the two forms differ by about 5e-12 relative, so expect that much disagreement against those implementations on a strongly trending series, and do not attribute it to the seed or the smoothing factor.</li>
    * <li>Implementations disagree on how the inner EMA is seeded — TA-Lib uses its own EMA convention (the simple average of the first {@code n} de-lagged values), where Tulip Indicators seeds from a single raw price and so emits its first value earlier and converges to these values only after many bars. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, TA-Lib seeds it with the first de-lagged value instead.</li>
    * <li>ZLEMA inherits EMA's unstable period rather than owning one: {@code TA_SetUnstablePeriod(TA_FUNC_UNST_EMA, ...)} moves ZLEMA's first output too.</li>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#zlemaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price series, close by convention.
    * @param optInTimePeriod Number of bars in the exponential average; the
    *        de-lag distance derives from it (default 30; range 1..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Zero-lag exponential moving average of the input. Must hold
    *        at least {@code endIdx - max(startIdx, zlemaLookback(...)) + 1} values,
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
    * @see Core#ema
    * @see Core#dema
    * @see Core#tema
    * @see Core#hma
    * @see Core#ma
    */
   public OutRange zlema( int startIdx,
                          int endIdx,
                          double inReal[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("ZLEMA", startIdx, endIdx);
      int guardStart = clampedStart("ZLEMA", startIdx, zlemaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ZLEMA", "inReal", inReal, guardInLen);
      requireLength("ZLEMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = zlemaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ZLEMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * ZLEMA applies an <a
    * href="https://ta-lib.org/functions/ema">{@code EMA}</a> to de-lagged
    * prices so it responds to trend changes sooner than a standard EMA. The
    * Zero-Lag Exponential Moving Average feeds the EMA a series that
    * extrapolates price forward by the EMA's own lag, cancelling that lag to
    * first order. It tracks a trend far more closely than an EMA of the same
    * length, at the cost of overshooting sharp reversals — the extrapolation
    * keeps pushing in the old direction for a few bars. Read it as an EMA that
    * turns sooner: crossings of price and average, and changes in its slope,
    * arrive earlier than the equivalent EMA signal, and its overshoot after a
    * spike is a property of the filter rather than a move in the market. ZLEMA
    * is also selectable as a moving-average type ({@code TA_MAType_ZLEMA})
    * wherever an {@code optInMAType} parameter is accepted (<a
    * href="https://ta-lib.org/functions/ma">{@code MA}</a>, <a
    * href="https://ta-lib.org/functions/bbands">{@code BBANDS}</a>, <a
    * href="https://ta-lib.org/functions/stoch">{@code STOCH}</a>, <a
    * href="https://ta-lib.org/functions/macdext">{@code MACDEXT}</a>, ...).
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/zlema">ta-lib.org/functions/zlema</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li><b>The paper this indicator is usually credited to describes a different filter.</b> Ehlers and Way's <i>Zero Lag (Well, Almost)</i> specifies an error-correcting EMA with a per-bar gain search; neither the de-lagged series nor the {@code (n-1)/2} lag appears anywhere in it. What TA-Lib ships here is the de-lagged-EMA construction published under the "zero lag" name by Tulip Indicators, pandas-ta, TradingView Pine and others, for which no primary source is traceable.</li>
    * <li>{@code lag} <b>truncates</b>: {@code Integer((n-1)/2)}. For an even period that is one bar shorter than the round-to-nearest convention some descriptions use, which moves the whole line, not just its warm-up. Tulip Indicators, pandas-ta and Pine all truncate. R's TTR instead takes the lag as {@code (n+1)/2} without truncating, and for an even period interpolates between the two bars either side of it: a de-lag one to one and a half bars longer than this one, so its line stays apart from these values however long the series runs.</li>
    * <li>The de-lag is computed as {@code 2 * Price - Price[lag]} in one rounding, rather than the algebraically equal {@code Price + (Price - Price[lag])} that Tulip Indicators, TradingView Pine and the Wikipedia statement use. The second form's extra rounding is one unit in the last place of the larger price — negligible against the de-lagged value, except where that value nearly cancels. When price is near double its value {@code lag} bars ago the two forms differ by about 5e-12 relative, so expect that much disagreement against those implementations on a strongly trending series, and do not attribute it to the seed or the smoothing factor.</li>
    * <li>Implementations disagree on how the inner EMA is seeded — TA-Lib uses its own EMA convention (the simple average of the first {@code n} de-lagged values), where Tulip Indicators seeds from a single raw price and so emits its first value earlier and converges to these values only after many bars. Under the <a href="https://ta-lib.org/spec/settings-threads/#ema-variation">EMA variation</a> {@code FIRST_BAR_SEED}, TA-Lib seeds it with the first de-lagged value instead.</li>
    * <li>ZLEMA inherits EMA's unstable period rather than owning one: {@code TA_SetUnstablePeriod(TA_FUNC_UNST_EMA, ...)} moves ZLEMA's first output too.</li>
    * <li>A period of 1 performs no smoothing: the output is a copy of the input.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#zlemaLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Source price series, close by convention.
    * @param optInTimePeriod Number of bars in the exponential average; the
    *        de-lag distance derives from it (default 30; range 1..100000;
    *        {@code Integer.MIN_VALUE} selects the default).
    * @param outReal Zero-lag exponential moving average of the input. Must hold
    *        at least {@code endIdx - max(startIdx, zlemaLookback(...)) + 1} values,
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
    * @see Core#ema
    * @see Core#dema
    * @see Core#tema
    * @see Core#hma
    * @see Core#ma
    */
   public OutRange zlema( int startIdx,
                          int endIdx,
                          float inReal[],
                          int optInTimePeriod,
                          double outReal[] )
   {
      requireIndexRange("ZLEMA", startIdx, endIdx);
      int guardStart = clampedStart("ZLEMA", startIdx, zlemaLookback(optInTimePeriod));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("ZLEMA", "inReal", inReal, guardInLen);
      requireLength("ZLEMA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = zlemaImpl(startIdx, endIdx, inReal, optInTimePeriod, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("ZLEMA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live ZLEMA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#zlema} over the same series.
    * Open with {@link Core#zlemaOpen}; there is no close — the handle is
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
   public static final class ZlemaStream {
      private int outRangeBegIdx;
      private int ringCap_trailingIdx;
      private double emaBeta2;
      private double emaK;
      private double held;
      private double cur_outReal;
      private double backMA;
      private int ringPos_trailingIdx;
      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a
         period of 1: update's fast path tests this alone. */
      private int left;
      private double[] ring_trailingIdx_inReal;

      private ZlemaStream() { }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#zlema} reports over the same bars: the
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
      public OutRange outRange() { return new OutRange(outRangeBegIdx, INDEX_MAX + 1 - outRangeBegIdx - (left & 0x7FFFFFFF)); }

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
         if( (this.left & 0x7FFFFFFF) == 0 )
            throw failure("ZLEMA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private ZlemaStream( ZlemaStream other ) {
         this.left = other.left;
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.backMA = other.backMA;
         this.emaBeta2 = other.emaBeta2;
         this.held = other.held;
         this.emaK = other.emaK;
         this.ringPos_trailingIdx = other.ringPos_trailingIdx;
         this.ringCap_trailingIdx = other.ringCap_trailingIdx;
         this.ring_trailingIdx_inReal = other.ring_trailingIdx_inReal.clone();
         this.cur_outReal = other.cur_outReal;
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
         int left = this.left;
         if( left <= 0 ) {
            if( (left & 0x7FFFFFFF) == 0 )
               throw failure("ZLEMA update", RetCode.OUT_OF_RANGE_END_INDEX);
            if( !Double.isFinite(inReal) )
               throw nonFiniteBar("ZLEMA update", "inReal");
            Core.zlemaRareStepImpl(this, inReal);
            this.left = left - 1;
            return this.cur_outReal;
         }
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("ZLEMA update", "inReal");
         Core.zlemaStepImpl(this, inReal);
         this.left = left - 1;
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
            throw nonFiniteBar("ZLEMA peek", "inReal");
         ZlemaStream sp = this;
         double tempReal;
         double tempK;
         double newMA;
         double backMA = sp.backMA;
         double cur_outReal;
         double held = sp.held;
         int pkSlot0 = -1;
         double pkVal0 = 0.0;
         if( sp.ringCap_trailingIdx == 0 ) {
            if( sp.left < 0 ) {
               cur_outReal = inReal;
               return cur_outReal ;
            }
            pkSlot0 = 0;
            pkVal0 = inReal;
         }
         tempReal = 2.0 * inReal - ((sp.ringPos_trailingIdx != pkSlot0) ? sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] : pkVal0);
         tempK = sp.emaK * tempReal;
         newMA = held + tempK;
         newMA = Math.fma(sp.emaBeta2, backMA, newMA);
         cur_outReal = newMA;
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
      public ZlemaStream clone() {
         return new ZlemaStream(this);
      }
   }
   private static void zlemaStepImpl( ZlemaStream sp, double inReal )
   {
      double tempReal;
      double tempK;
      double newMA;
      int ringPosL_trailingIdx;
      if( sp.ringCap_trailingIdx == 0 ) {
         sp.ring_trailingIdx_inReal[0] = inReal;
      }
      tempReal = 2.0 * inReal - sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
      tempK = sp.emaK * tempReal;
      newMA = sp.held + tempK;
      sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
      newMA = Math.fma(sp.emaBeta2, sp.backMA, newMA);
      sp.backMA = sp.cur_outReal;
      sp.cur_outReal = newMA;
      ringPosL_trailingIdx = sp.ringPos_trailingIdx;
      sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
      ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
      ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - sp.ringCap_trailingIdx >> 31);
      sp.ringPos_trailingIdx = ringPosL_trailingIdx;
   }
   private static void zlemaRareStepImpl( ZlemaStream sp, double inReal )
   {
      sp.cur_outReal = inReal;
   }
   private RetCode zlemaOpenImpl( ZlemaStream sp, double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[], int outStride )
   {
      double prevMA;
      double emaBeta;
      double backMA;
      double emaBeta2;
      double held;
      double emaK;
      double emaBackK;
      double tempReal = 0;
      double tempK = 0;
      double newMA = 0;
      int i = 0;
      int today;
      int trailingIdx;
      int outIdx;
      int lag;
      int lookbackTotal;
      int historyLen = inReal.length;
      int endIdx = historyLen - 1;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 100000 ) {
         return RetCode.BAD_PARAM;
      }
      if( startIdx >= historyLen ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 ) {
         int fillLb = zlemaLookback(optInTimePeriod);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.backMA = 0.0;
         sp.emaBeta2 = 0.0;
         sp.held = 0.0;
         sp.emaK = 0.0;
         sp.ringPos_trailingIdx = 0;
         sp.ringCap_trailingIdx = 0;
         sp.ring_trailingIdx_inReal = new double[1];
         outBegIdx.value = fillLb;
         outNBElement.value = historyLen - fillLb;
         if( outStride == 0 ) {
            outReal[0] = inReal[historyLen - 1];
         } else {
            for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {
               outReal[fillIdx] = inReal[fillLb + fillIdx];
            }
         }
         sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
         return RetCode.SUCCESS;
      }
      emaBeta = (double)(optInTimePeriod - 1) / (double)(optInTimePeriod + 1);
      emaBeta2 = emaBeta * emaBeta;
      emaBackK = 1.0 - emaBeta2;
      emaK = emaBackK / (1.0 + emaBeta);
      emaBackK = emaBackK - emaK;
      /* KEEP THIS ARITHMETIC EXACTLY AS WRITTEN -- the de-lag in one rounding
       * (2.0*c - l, not c + (c - l)), the seed sum accumulating from 0.0, and
       * ema.c's step. Together they make ZLEMA bit-for-bit equal to an EMA over a
       * materialised de-lagged series, which is the strongest gate this function
       * has. Reordering any one breaks that equality silently, and
       * the de-lag spelling is worth more than rounding noise: c + (c - l) rounds
       * twice, which is 5e-12 relative where 2c - l cancels.
       */
      lag = (optInTimePeriod - 1) / 2;
      lookbackTotal = zlemaLookback(optInTimePeriod);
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
         return RetCode.INSUFFICIENT_HISTORY ;
      }
      outBegIdx.value = startIdx;
      /* In-place safe (outReal == inReal): both of a bar's reads precede its
       * write, and trailingIdx >= outIdx + optInTimePeriod - 1, so the trailing
       * read never reaches a slot already written.
       */
      if( this.emaVariation == EMAVariation.FIRST_BAR_SEED ) {
         trailingIdx = 0;
         today = lag;
         prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
         today += 1;
         trailingIdx += 1;
      } else {
         trailingIdx = startIdx - lookbackTotal;
         today = trailingIdx + lag;
         i = optInTimePeriod;
         tempReal = 0.0;
         while( i-- > 0 ) {
            tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
            today += 1;
            trailingIdx += 1;
         }
         prevMA = tempReal / optInTimePeriod;
      }
      held = emaBeta * prevMA;
      /* 0, taken from emaBeta: Go hands out registers by what is still in use
       * here, and a plain 0.0 has the paired loop swap its two sums every pass.
       */
      backMA = emaBeta * 0.0;
      while( today <= startIdx ) {
         tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         today += 1;
         trailingIdx += 1;
      }
      outReal[0 * outStride] = prevMA;
      outIdx = 1;
      while( today <= endIdx ) {
         tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
         tempK = emaK * tempReal;
         newMA = held + tempK;
         held = emaBackK * tempReal;
         newMA = Math.fma(emaBeta2, backMA, newMA);
         backMA = prevMA;
         prevMA = newMA;
         today += 1;
         trailingIdx += 1;
         outReal[outIdx++ * outStride] = prevMA;
      }
      outNBElement.value = outIdx;
      /* Capture the live batch state into the handle. */
      int cap_trailingIdx = today - trailingIdx;
      if( cap_trailingIdx < 0 || cap_trailingIdx > historyLen ) {
         return RetCode.INTERNAL_ERROR;
      }
      int allocN_trailingIdx = (cap_trailingIdx > 0)? cap_trailingIdx : 1;
      double[] capRing_trailingIdx_inReal = new double[allocN_trailingIdx];
      System.arraycopy(inReal, historyLen - cap_trailingIdx, capRing_trailingIdx_inReal, 0, cap_trailingIdx);
      sp.backMA = backMA;
      sp.emaBeta2 = emaBeta2;
      sp.held = held;
      sp.emaK = emaK;
      sp.ringPos_trailingIdx = 0;
      sp.ringCap_trailingIdx = cap_trailingIdx;
      sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
      sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
      return RetCode.SUCCESS;
   }
   /* zlemaOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   ZlemaStream zlemaOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      ZlemaStream sp = new ZlemaStream();
      RetCode retCode = zlemaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ZLEMA openAndFill", inReal.length, startIdx, zlemaLookback(optInTimePeriod));
      }
      throw streamFailure("ZLEMA openAndFill", retCode);
   }
   /* Internal startIdx-anchored open behind zlemaOpen (composition seam). */
   ZlemaStream zlemaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )
   {
      ZlemaStream sp = new ZlemaStream();
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      double[] sink_outReal = new double[1];
      RetCode retCode = zlemaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = (optInTimePeriod == 1 ? Integer.MIN_VALUE : 0) + INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("ZLEMA open", inReal.length, startIdx, zlemaLookback(optInTimePeriod));
      }
      throw streamFailure("ZLEMA open", retCode);
   }
   /**
    * Open a live ZLEMA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#zlema} at that bar.
    * <p>The history must hold at least {@code zlemaLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} selects a parameter's documented default,
    * as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public ZlemaStream zlemaOpen( double inReal[], int optInTimePeriod )
   {
      requireArgument("ZLEMA open", "inReal", inReal);
      requireHistory("ZLEMA open", inReal.length);
      return zlemaOpenInternal(inReal, 0, optInTimePeriod);
   }
   /**
    * {@link Core#zlemaOpen} that also fills the output array(s) bit-identically
    * to {@link Core#zlema} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link ZlemaStream#outRange()}.
    */
   public ZlemaStream zlemaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )
   {
      requireArgument("ZLEMA openAndFill", "inReal", inReal);
      requireHistory("ZLEMA openAndFill", inReal.length);
      int guardOutLen = openFillCount("ZLEMA openAndFill", inReal.length, zlemaLookback(optInTimePeriod));
      requireLength("ZLEMA openAndFill", "outReal", outReal, guardOutLen);
      if( outReal == inReal ) {
         throw streamFailure("ZLEMA openAndFill", RetCode.BAD_PARAM);
      }
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      return zlemaOpenAndFillInternal(inReal, 0, optInTimePeriod, outBegIdx, outNBElement, outReal);
   }
   private double zlemaStepTape( ZlemaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      double tempReal;
      double tempK;
      double newMA;
      tempReal = 2.0 * inReal - tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
      tempK = sp.emaK * tempReal;
      newMA = sp.held + tempK;
      sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
      newMA = Math.fma(sp.emaBeta2, sp.backMA, newMA);
      sp.backMA = sp.cur_outReal;
      sp.cur_outReal = newMA;
      sp.left--;
      return sp.cur_outReal;
   }
   private double zlemaPeekTape( ZlemaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      double tempReal;
      double tempK;
      double newMA;
      double backMA = sp.backMA;
      double cur_outReal;
      double held = sp.held;
      int pkSlot0;
      double pkVal0;
      pkSlot0 = tapeBase & tapeMask;
      pkVal0 = inReal;
      tempReal = 2.0 * inReal - ((((tapeBase - sp.ringCap_trailingIdx) & tapeMask) != pkSlot0) ? tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask] : pkVal0);
      tempK = sp.emaK * tempReal;
      newMA = held + tempK;
      newMA = Math.fma(sp.emaBeta2, backMA, newMA);
      cur_outReal = newMA;
      return cur_outReal;
   }
   private int zlemaTapeDetach( ZlemaStream sp )
   {
      int reach = 0;
      sp.ring_trailingIdx_inReal = new double[0];
      if( sp.ringCap_trailingIdx > reach ) {
         reach = sp.ringCap_trailingIdx;
      }
      return reach;
   }
